package media

import (
	"encoding/json"
	"testing"

	"mo-gallery-desktop/image"
)

// 本地资源库 / 上传调用链交给 Go 的 EXIF，必须是**嵌套的 gps**。
//
// 这条断言看起来只是在测 JSON —— 它真正钉住的是一个已经踩过的坑：本地资源库里
// 的元数据是**扁平**的（`latitude` / `longitude` 直接挂在 exif 上，见
// LocalAssetExif），而 Go 的 `image.ExifData` 只认嵌套的 `gps: {latitude, longitude}`。
// 前端一度只把扁平那份透传上来，于是从本地库上传的照片在站点上全都没有定位信息，
// 而且**不报错** —— 只有比对数据库才看得出来。
func TestExifGPSShapeContract(t *testing.T) {
	t.Run("nested gps is decoded", func(t *testing.T) {
		var exif image.ExifData
		if err := json.Unmarshal([]byte(`{"cameraMake":"FUJIFILM","gps":{"latitude":31.2304,"longitude":121.4737}}`), &exif); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if exif.GPS == nil {
			t.Fatal("nested gps was not decoded")
		}
		if exif.GPS.Latitude != 31.2304 || exif.GPS.Longitude != 121.4737 {
			t.Fatalf("unexpected coordinates: %+v", *exif.GPS)
		}
	})

	// 扁平坐标解出 nil 是 Go 的既定行为（字段名对不上），不是 bug ——
	// 但正因为如此，前端**必须**额外补一个嵌套的 gps，否则 GPS 就静悄悄丢了。
	t.Run("flat coordinates do not reach GPS", func(t *testing.T) {
		var exif image.ExifData
		if err := json.Unmarshal([]byte(`{"cameraMake":"FUJIFILM","latitude":31.2304,"longitude":121.4737}`), &exif); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if exif.GPS != nil {
			t.Fatalf("flat coordinates unexpectedly populated GPS: %+v", *exif.GPS)
		}
	})
}

// buildExifJSON 是真正发往服务端的载荷：gps 要序列化成**字符串**字段
// （服务端 exif_json 里 gps 是 JSON 字符串，由 sanitizeJsonString 校验），
// 并且坐标不能丢、没测到的海拔不能凭空补 0。
func TestBuildExifJSONCarriesGPS(t *testing.T) {
	raw := buildExifJSON(&image.ExifData{
		CameraMake:  "FUJIFILM",
		CameraModel: "X100V",
		GPS:         &image.GPSData{Latitude: 31.2304, Longitude: 121.4737},
	})
	if raw == "" {
		t.Fatal("expected a non-empty exif payload")
	}

	var payload map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		t.Fatalf("exif payload is not valid JSON: %v", err)
	}

	gpsString, ok := payload["gps"].(string)
	if !ok {
		t.Fatalf("gps should be present as a JSON string, got %T", payload["gps"])
	}

	var gps map[string]float64
	if err := json.Unmarshal([]byte(gpsString), &gps); err != nil {
		t.Fatalf("gps string is not valid JSON: %v", err)
	}
	if gps["latitude"] != 31.2304 || gps["longitude"] != 121.4737 {
		t.Fatalf("unexpected coordinates in payload: %+v", gps)
	}
	if _, exists := gps["altitude"]; exists {
		t.Fatal("altitude should be omitted when it was not recorded")
	}
}

// 完全不带 GPS 的照片不该生成空的 gps 字段（否则服务端会存一个无效的 "null"/"{}"）。
func TestBuildExifJSONOmitsGPSWhenAbsent(t *testing.T) {
	raw := buildExifJSON(&image.ExifData{CameraMake: "FUJIFILM"})
	if raw == "" {
		t.Fatal("expected a non-empty exif payload")
	}
	var payload map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		t.Fatalf("exif payload is not valid JSON: %v", err)
	}
	if _, exists := payload["gps"]; exists {
		t.Fatalf("gps should be absent for a photo without coordinates, got %v", payload["gps"])
	}
}
