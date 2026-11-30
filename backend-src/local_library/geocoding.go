package local_library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"mo-gallery-desktop/config"
	"mo-gallery-desktop/services/core"
)

type GeocodingSettings struct {
	APIKey   string `json:"apiKey"`
	Language string `json:"language"`
}

type GeocodedLocation struct {
	Formatted   string  `json:"formatted"`
	ResultType  string  `json:"result_type"`
	Distance    float64 `json:"distance"`
	Country     string  `json:"country"`
	CountryCode string  `json:"country_code"`
	State       string  `json:"state"`
	County      string  `json:"county"`
	City        string  `json:"city"`
	District    string  `json:"district"`
	Suburb      string  `json:"suburb"`
	Street      string  `json:"street"`
	HouseNumber string  `json:"housenumber"`
	Postcode    string  `json:"postcode"`
	Datasource  struct {
		Attribution string `json:"attribution"`
		URL         string `json:"url"`
	} `json:"datasource"`
}

type GeocodingResult struct {
	Enabled  bool              `json:"enabled"`
	Location *GeocodedLocation `json:"location"`
}

type Geocoder struct {
	settingsPath   string
	settingsMu     sync.Mutex
	gate           chan struct{}
	lastRequest    time.Time
	requestCount   uint64
	client         *http.Client
	backfillMu     sync.Mutex
	backfill       LocationBackfillStatus
	backfillCancel context.CancelFunc
}

func NewGeocoder(settingsDir string) *Geocoder {
	client := core.HTTPClient()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Geocoder{
		settingsPath: filepath.Join(settingsDir, "library-location.json"),
		gate:         make(chan struct{}, 1),
		client:       client,
		backfill:     LocationBackfillStatus{State: "idle"},
	}
}

func (g *Geocoder) Settings() (GeocodingSettings, error) {
	g.settingsMu.Lock()
	defer g.settingsMu.Unlock()
	var settings GeocodingSettings
	data, err := os.ReadFile(g.settingsPath)
	if errors.Is(err, os.ErrNotExist) {
		return settings, nil
	}
	if err != nil {
		return settings, fmt.Errorf("读取拍摄位置设置失败: %w", err)
	}
	if err := json.Unmarshal(data, &settings); err != nil {
		return GeocodingSettings{}, errors.New("拍摄位置配置文件格式无效")
	}
	key, err := config.DecryptPassword(settings.APIKey)
	if err != nil {
		return GeocodingSettings{}, errors.New("无法解密 Geoapify API Key，请重新保存设置")
	}
	settings.APIKey = key
	return settings, nil
}

func (g *Geocoder) SaveSettings(settings GeocodingSettings) error {
	g.backfillMu.Lock()
	defer g.backfillMu.Unlock()
	if g.backfill.State == "running" {
		return errors.New("请先停止地址补全，再修改拍摄位置设置")
	}
	if settings.Language != "" && settings.Language != "zh" && settings.Language != "en" {
		return errors.New("不支持的位置语言")
	}
	g.settingsMu.Lock()
	defer g.settingsMu.Unlock()
	key, err := config.EncryptPassword(strings.TrimSpace(settings.APIKey))
	if err != nil {
		return errors.New("无法加密 Geoapify API Key")
	}
	if err := os.MkdirAll(filepath.Dir(g.settingsPath), 0o700); err != nil {
		return fmt.Errorf("创建拍摄位置配置目录失败: %w", err)
	}
	return writeJSONAtomic(g.settingsPath, GeocodingSettings{APIKey: key, Language: settings.Language})
}

func (g *Geocoder) Resolve(ctx context.Context, manager *Manager, root string, latitude, longitude float64, appLanguage string) (GeocodingResult, error) {
	settings, err := g.Settings()
	if err != nil {
		return GeocodingResult{}, err
	}
	language, err := settings.resultLanguage(appLanguage)
	if err != nil {
		return GeocodingResult{}, err
	}
	if err := validateGeocodingCoordinates(latitude, longitude, language); err != nil {
		return GeocodingResult{}, err
	}
	if settings.APIKey == "" {
		return GeocodingResult{}, nil
	}
	session, queryContext, release, err := manager.locationSession(ctx, root)
	if err != nil {
		return GeocodingResult{}, err
	}
	defer release()
	location, _, err := g.resolveStored(queryContext, session.store, settings.APIKey, latitude, longitude, language)
	return GeocodingResult{Enabled: true, Location: location}, err
}

func (s GeocodingSettings) resultLanguage(appLanguage string) (string, error) {
	language := s.Language
	if language == "" {
		language = appLanguage
	}
	if language != "zh" && language != "en" {
		return "", errors.New("不支持的位置语言")
	}
	return language, nil
}

func (g *Geocoder) resolveStored(ctx context.Context, database *store, apiKey string, latitude, longitude float64, language string) (*GeocodedLocation, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := g.acquire(ctx); err != nil {
		return nil, false, err
	}
	defer func() { <-g.gate }()
	location, err := database.geocodedLocation(ctx, latitude, longitude, language)
	if err != nil || location != nil {
		return location, false, err
	}
	previousRequests := g.requestCount
	location, err = g.request(ctx, apiKey, latitude, longitude, language)
	requested := g.requestCount != previousRequests
	if err != nil || location == nil {
		return location, requested, err
	}
	if err := database.saveGeocodedLocation(ctx, latitude, longitude, language, location); err != nil {
		return nil, true, fmt.Errorf("保存拍摄位置失败: %w", err)
	}
	return location, true, nil
}

func (g *Geocoder) Test(ctx context.Context, apiKey, language string) (*GeocodedLocation, error) {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return nil, errors.New("请填写 Geoapify API Key")
	}
	if err := validateGeocodingCoordinates(52.516275, 13.377704, language); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := g.acquire(ctx); err != nil {
		return nil, err
	}
	defer func() { <-g.gate }()
	location, err := g.request(ctx, apiKey, 52.516275, 13.377704, language)
	if err == nil && location == nil {
		return nil, errors.New("Geoapify 未返回测试位置")
	}
	return location, err
}

func (g *Geocoder) acquire(ctx context.Context) error {
	select {
	case g.gate <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (g *Geocoder) request(ctx context.Context, apiKey string, latitude, longitude float64, language string) (*GeocodedLocation, error) {
	if delay := time.Until(g.lastRequest.Add(250 * time.Millisecond)); delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	query := url.Values{
		"lat": {coordinateText(latitude)}, "lon": {coordinateText(longitude)},
		"lang": {language}, "format": {"json"}, "limit": {"1"}, "apiKey": {apiKey},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.geoapify.com/v1/geocode/reverse?"+query.Encode(), nil)
	if err != nil {
		return nil, errors.New("无法创建 Geoapify 请求")
	}
	g.lastRequest = time.Now()
	g.requestCount++
	resp, err := g.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("无法连接 Geoapify，请检查网络后重试")
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return nil, errors.New("Geoapify API Key 无效或访问受限，请检查密钥及访问限制")
	case http.StatusTooManyRequests:
		return nil, errors.New("Geoapify 请求达到额度或频率限制，请稍后重试")
	default:
		return nil, fmt.Errorf("Geoapify 请求失败（HTTP %d）", resp.StatusCode)
	}
	var body struct {
		Results *[]GeocodedLocation `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&body); err != nil || body.Results == nil {
		return nil, errors.New("Geoapify 返回了无效的位置数据")
	}
	if len(*body.Results) == 0 {
		return nil, nil
	}
	location := (*body.Results)[0]
	if strings.TrimSpace(location.Formatted) == "" {
		return nil, errors.New("Geoapify 未返回有效的地址")
	}
	return &location, nil
}

func validateGeocodingCoordinates(latitude, longitude float64, language string) error {
	if math.IsNaN(latitude) || math.IsInf(latitude, 0) || math.Abs(latitude) > 90 ||
		math.IsNaN(longitude) || math.IsInf(longitude, 0) || math.Abs(longitude) > 180 {
		return errors.New("GPS 经纬度无效")
	}
	if language != "zh" && language != "en" {
		return errors.New("不支持的位置语言")
	}
	return nil
}

func coordinateText(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}
