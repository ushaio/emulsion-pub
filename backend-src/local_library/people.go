package local_library

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

// 人物分组的对外接口（Step7）：列表、详情，以及用户的纠正动作——命名、换封面、
// 合并、移出、并入、隐藏、删除、清空。
//
// 所有变更都通过 Manager 暴露（app.go 再包一层给 Wails bindings）。分组身份
// person_id 由模型空间与成员推导，所以每次变更都能从 person_id 自己找到它属于
// 哪个 (model_id, model_version)，调用方不需要传模型参数。

const (
	// maxPersonNameLength 与其它组织名称（标签、收藏夹）保持同一量级：名字是给
	// 人看的短标签，不是备注栏。
	maxPersonNameLength = 80
	// peopleGroupsDefaultLimit / peopleGroupsMaxLimit 限制一次读多少分组：网格是
	// 虚拟滚动，一页给 200 个足够铺满视口，也避免一次把上万个组读进内存。
	peopleGroupsDefaultLimit = 200
	peopleGroupsMaxLimit     = 1000
	// personFacesDefaultLimit / personFacesMaxLimit 限制一次读多少张脸，理由同上。
	personFacesDefaultLimit = 200
	personFacesMaxLimit     = 500
	// maxPersonDeleteBatch 限制一次删除多少个分组：批量删除是用户多选触发的，
	// 上限存在的意义是别让 IN 子句的参数数量失控。
	maxPersonDeleteBatch = 1000
)

// PeopleGroupQuery 是人物网格的查询条件。State 为空时只返回用户能操作的分组
// （candidate / confirmed）；hidden 与 rejected（删除后的墓碑）要显式查询。
type PeopleGroupQuery struct {
	State        string `json:"state,omitempty"`
	NameContains string `json:"nameContains,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	Offset       int    `json:"offset,omitempty"`
}

// PersonGroupDTO 是网格里的一格：一个人物分组 + 足够渲染封面的信息。
type PersonGroupDTO struct {
	Kind         string  `json:"kind"`
	PersonID     string  `json:"personId"`
	Name         string  `json:"name,omitempty"`
	State        string  `json:"state"`
	FaceCount    int     `json:"faceCount"`
	CoverFaceID  string  `json:"coverFaceId,omitempty"`
	CoverAssetID AssetID `json:"coverAssetId,omitempty"`
	// CoverURL 是封面那张脸的裁剪图地址（含内容版本键）。人脸缩略图由后端裁剪
	// 并缓存，前端不自己拼缓存键——键算错只会得到 404。
	CoverURL  string `json:"coverUrl,omitempty"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`

	coverModifiedAtNS int64
	coverByteSize     int64
}

// PersonFaceDTO 是分组详情里的一张脸。Membership/Source 让界面能标出哪些是
// 用户手工钉住的（manual）以及自动聚类来的（automatic）。
type PersonFaceDTO struct {
	FaceID     string  `json:"faceId"`
	AssetID    AssetID `json:"assetId"`
	BBoxX      float64 `json:"bboxX"`
	BBoxY      float64 `json:"bboxY"`
	BBoxW      float64 `json:"bboxW"`
	BBoxH      float64 `json:"bboxH"`
	Confidence float64 `json:"confidence"`
	Quality    string  `json:"quality"`
	Membership string  `json:"membership"`
	Source     string  `json:"source"`
	CreatedAt  int64   `json:"createdAt"`
	// URL 是这张脸的裁剪图地址（含内容版本键）。
	URL string `json:"url,omitempty"`

	modifiedAtNS int64
	byteSize     int64
}

// AssetPersonDTO 是「这张照片上有谁」的一条：一个人物分组，加上这张照片上
// 属于该分组的那张脸（用于画一个小头像）。
type AssetPersonDTO struct {
	PersonID   string  `json:"personId"`
	Name       string  `json:"name,omitempty"`
	State      string  `json:"state"`
	FaceID     string  `json:"faceId"`
	Confidence float64 `json:"confidence"`
	Quality    string  `json:"quality"`
	Membership string  `json:"membership"`
	AssetID    AssetID `json:"assetId"`
	URL        string  `json:"url,omitempty"`

	modifiedAtNS int64
	byteSize     int64
}

// PersonGroupDetailDTO 是分组详情：分组本身 + 这一页人脸 + 分页与排除计数。
// ExcludedCount 让界面能显示「已移出 N 张」而不必再查一次。
type PersonGroupDetailDTO struct {
	PersonGroupDTO
	Faces         []PersonFaceDTO `json:"faces"`
	FaceTotal     int             `json:"faceTotal"`
	ExcludedCount int             `json:"excludedCount"`
	FaceOffset    int             `json:"faceOffset"`
}

// PersonDeleteResult 报告一次删除动了多少东西。Models 只在「连模型一起删」
// 时非零。
type PersonDeleteResult struct {
	Groups int `json:"groups"`
	Faces  int `json:"faces"`
	Assets int `json:"assets"`
	Models int `json:"models,omitempty"`
}

// ListPeopleGroups 读人物网格的一页。识别器还没装时返回空列表而不是报错：
// 「还没分析过」是正常状态，界面该显示空态而不是错误。
func (m *Manager) ListPeopleGroups(query PeopleGroupQuery) ([]PersonGroupDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	filter, err := normalizePeopleGroupQuery(query)
	if err != nil {
		return nil, err
	}
	target, err := session.store.faceIndexTarget(session.ctx)
	if err != nil {
		if errors.Is(err, errFaceModelNotInstalled) {
			return []PersonGroupDTO{}, nil
		}
		return nil, err
	}
	groups, err := session.store.listPeopleGroups(session.ctx, target.ModelID, target.ModelVersion, filter)
	if err != nil {
		return nil, err
	}
	for i := range groups {
		fillPersonGroupCoverURL(session.manifest.LibraryID, &groups[i])
	}
	return groups, nil
}

// GetPersonGroup 读一个人物分组的详情与一页人脸。
func (m *Manager) GetPersonGroup(personID string, faceLimit, faceOffset int) (PersonGroupDetailDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonGroupDetailDTO{}, err
	}
	personID, err = normalizePersonID(personID)
	if err != nil {
		return PersonGroupDetailDTO{}, err
	}
	if faceOffset < 0 {
		return PersonGroupDetailDTO{}, newError(ErrPersonInvalid, "人脸分页偏移无效", map[string]any{"faceOffset": faceOffset})
	}
	if faceLimit <= 0 {
		faceLimit = personFacesDefaultLimit
	}
	if faceLimit > personFacesMaxLimit {
		return PersonGroupDetailDTO{}, newError(ErrPersonInvalid, "人脸分页过大", map[string]any{"max": personFacesMaxLimit})
	}
	group, err := m.personGroupDTO(session.ctx, session.store, session.manifest.LibraryID, personID)
	if err != nil {
		return PersonGroupDetailDTO{}, err
	}
	faces, total, excluded, err := session.store.personGroupFaces(session.ctx, personID, faceLimit, faceOffset)
	if err != nil {
		return PersonGroupDetailDTO{}, err
	}
	for i := range faces {
		fillPersonFaceURL(session.manifest.LibraryID, &faces[i])
	}
	return PersonGroupDetailDTO{
		PersonGroupDTO: group,
		Faces:          faces,
		FaceTotal:      total,
		ExcludedCount:  excluded,
		FaceOffset:     faceOffset,
	}, nil
}

// RenamePersonGroup 给分组起名字（空名字表示清除命名）。
func (m *Manager) RenamePersonGroup(personID string, name string) (PersonGroupDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonGroupDTO{}, err
	}
	personID, err = normalizePersonID(personID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	name, err = normalizePersonName(name)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	if err := session.store.renamePersonGroup(session.ctx, personID, name, unixMillis(time.Now())); err != nil {
		return PersonGroupDTO{}, err
	}
	return m.personGroupDTO(session.ctx, session.store, session.manifest.LibraryID, personID)
}

// SetPersonGroupCover 换封面。
func (m *Manager) SetPersonGroupCover(personID string, faceID string) (PersonGroupDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonGroupDTO{}, err
	}
	personID, err = normalizePersonID(personID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	faceID = strings.TrimSpace(faceID)
	if faceID == "" {
		return PersonGroupDTO{}, newError(ErrPersonInvalid, "封面人脸标识无效", nil)
	}
	if err := session.store.setPersonGroupCover(session.ctx, personID, faceID, unixMillis(time.Now())); err != nil {
		return PersonGroupDTO{}, err
	}
	return m.personGroupDTO(session.ctx, session.store, session.manifest.LibraryID, personID)
}

// SetPersonGroupState 改分组状态：'confirmed' 是用户确认过，'hidden' 从默认
// 列表隐藏，'rejected' 是删除后的墓碑，'candidate' 让它重新参与自动聚类。
func (m *Manager) SetPersonGroupState(personID string, state string) (PersonGroupDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonGroupDTO{}, err
	}
	personID, err = normalizePersonID(personID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	state = strings.TrimSpace(state)
	if !validPersonGroupState(state) {
		return PersonGroupDTO{}, newError(ErrPersonInvalid, "分组状态无效", map[string]any{"state": state})
	}
	if err := session.store.setPersonGroupState(session.ctx, personID, state, unixMillis(time.Now())); err != nil {
		return PersonGroupDTO{}, err
	}
	return m.personGroupDTO(session.ctx, session.store, session.manifest.LibraryID, personID)
}

// MergePersonGroups 把 source 并进 target，返回合并后的 target。
func (m *Manager) MergePersonGroups(sourceID string, targetID string) (PersonGroupDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonGroupDTO{}, err
	}
	sourceID, err = normalizePersonID(sourceID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	targetID, err = normalizePersonID(targetID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	if sourceID == targetID {
		return PersonGroupDTO{}, newError(ErrPersonInvalid, "不能把分组并进它自己", map[string]any{"personId": sourceID})
	}
	if err := session.store.mergePersonGroups(session.ctx, sourceID, targetID, unixMillis(time.Now())); err != nil {
		return PersonGroupDTO{}, err
	}
	return m.personGroupDTO(session.ctx, session.store, session.manifest.LibraryID, targetID)
}

// RemoveFaceFromPerson 把一张脸移出分组（「这张脸不是这个人」）。
func (m *Manager) RemoveFaceFromPerson(personID string, faceID string) (PersonGroupDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonGroupDTO{}, err
	}
	personID, err = normalizePersonID(personID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	faceID = strings.TrimSpace(faceID)
	if faceID == "" {
		return PersonGroupDTO{}, newError(ErrPersonInvalid, "人脸标识无效", nil)
	}
	if err := session.store.removeFaceFromPerson(session.ctx, personID, faceID, unixMillis(time.Now())); err != nil {
		return PersonGroupDTO{}, err
	}
	return m.personGroupDTO(session.ctx, session.store, session.manifest.LibraryID, personID)
}

// AssignFaceToPerson 把一张脸指给某个人（从别的分组抢过来也算）。
func (m *Manager) AssignFaceToPerson(personID string, faceID string) (PersonGroupDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonGroupDTO{}, err
	}
	personID, err = normalizePersonID(personID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	faceID = strings.TrimSpace(faceID)
	if faceID == "" {
		return PersonGroupDTO{}, newError(ErrPersonInvalid, "人脸标识无效", nil)
	}
	if err := session.store.assignFaceToPerson(session.ctx, personID, faceID, unixMillis(time.Now())); err != nil {
		return PersonGroupDTO{}, err
	}
	return m.personGroupDTO(session.ctx, session.store, session.manifest.LibraryID, personID)
}

// DeletePersonGroups 删除分组：保留墓碑行，重建不会把它们重新聚出来。
func (m *Manager) DeletePersonGroups(personIDs []string) (PersonDeleteResult, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonDeleteResult{}, err
	}
	if len(personIDs) == 0 {
		return PersonDeleteResult{}, newError(ErrPersonInvalid, "没有指定要删除的分组", nil)
	}
	if len(personIDs) > maxPersonDeleteBatch {
		return PersonDeleteResult{}, newError(ErrPersonInvalid, "一次删除的分组过多", map[string]any{"max": maxPersonDeleteBatch})
	}
	normalized := make([]string, 0, len(personIDs))
	for _, personID := range personIDs {
		value, err := normalizePersonID(personID)
		if err != nil {
			return PersonDeleteResult{}, err
		}
		normalized = append(normalized, value)
	}
	return session.store.deletePersonGroups(session.ctx, normalized, unixMillis(time.Now()))
}

// DeleteAllFaceData 清空人脸相关的全部数据（索引、人脸、分组），可选连模型
// 一起删。这是隐私开关：用户点它就该回到「这台机器上没有人脸数据」的状态。
//
// 模型文件在数据库事务提交之后才删：先删文件会让「模型行还在、文件已丢」变成
// 校验失败的脏状态。正在跑的人脸索引先叫停并等它收尾，否则它会在清理之后又把
// 结果写回来。
func (m *Manager) DeleteAllFaceData(deleteModels bool) (PersonDeleteResult, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return PersonDeleteResult{}, err
	}
	var records []faceModelRecord
	if deleteModels {
		records, err = session.store.listFaceModels(session.ctx)
		if err != nil {
			return PersonDeleteResult{}, err
		}
	}
	m.cancelFaceIndexRun()
	result, err := session.store.deleteAllFaceData(session.ctx, deleteModels)
	if err != nil {
		return PersonDeleteResult{}, err
	}
	if deleteModels {
		for _, record := range records {
			path := filepath.Join(m.faceModelsDir, record.File)
			if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
				log.Printf("[people] 删除模型文件失败 %s: %v", path, err)
			}
		}
		m.publishFaceModelsStatus(FaceModelsStatus{State: FaceModelsStateIdle, UpdatedAt: unixMillis(time.Now())})
		m.publishRecognitionModelsStatus("animals", FaceModelsStatus{State: FaceModelsStateIdle})
	}
	m.publishFaceIndexStatus(FaceIndexStatus{State: FaceIndexStateIdle, UpdatedAt: unixMillis(time.Now())})
	return result, nil
}

// personGroupDTO 读出一个人物分组并补齐计数与封面资产——列表查询在 SQL 里做了
// 同样的事，单个分组则走这条更短的路径。libraryID 只用来拼封面地址。
func (m *Manager) personGroupDTO(ctx context.Context, s *store, libraryID LibraryID, personID string) (PersonGroupDTO, error) {
	group, ok, err := s.personGroupByID(ctx, personID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	if !ok {
		return PersonGroupDTO{}, newError(ErrPersonNotFound, "人物分组不存在", map[string]any{"personId": personID})
	}
	count, coverAssetID, err := s.personGroupStats(ctx, personID, group.CoverFaceID)
	if err != nil {
		return PersonGroupDTO{}, err
	}
	dto := PersonGroupDTO{
		Kind:         recognitionGroupKind(group.ModelID),
		PersonID:     group.PersonID,
		Name:         group.Name,
		State:        group.State,
		FaceCount:    count,
		CoverFaceID:  group.CoverFaceID,
		CoverAssetID: coverAssetID,
		CreatedAt:    group.CreatedAt,
		UpdatedAt:    group.UpdatedAt,
	}
	if dto.CoverFaceID != "" {
		if source, found, sourceErr := s.faceCropSourceFor(ctx, dto.CoverFaceID); sourceErr == nil && found {
			dto.coverModifiedAtNS = source.ModifiedAtNS
			dto.coverByteSize = source.ByteSize
		}
	}
	fillPersonGroupCoverURL(libraryID, &dto)
	return dto, nil
}

func normalizePeopleGroupQuery(query PeopleGroupQuery) (peopleGroupFilter, error) {
	filter := peopleGroupFilter{limit: peopleGroupsDefaultLimit, offset: query.Offset}
	if query.Limit > 0 {
		filter.limit = query.Limit
	}
	if query.Limit > peopleGroupsMaxLimit {
		return peopleGroupFilter{}, newError(ErrPersonInvalid, "查询数量过大", map[string]any{"max": peopleGroupsMaxLimit})
	}
	if filter.offset < 0 {
		return peopleGroupFilter{}, newError(ErrPersonInvalid, "查询偏移无效", map[string]any{"offset": filter.offset})
	}
	if state := strings.TrimSpace(query.State); state != "" {
		if !validPersonGroupState(state) {
			return peopleGroupFilter{}, newError(ErrPersonInvalid, "分组状态无效", map[string]any{"state": state})
		}
		filter.state = state
	}
	filter.nameContains = strings.TrimSpace(query.NameContains)
	return filter, nil
}

func normalizePersonID(personID string) (string, error) {
	trimmed := strings.TrimSpace(personID)
	if trimmed == "" {
		return "", newError(ErrPersonInvalid, "人物分组标识无效", nil)
	}
	return trimmed, nil
}

// normalizePersonName 允许空名字（清除命名），限制长度按 rune 计——中文名字
// 按字节算会莫名其妙地变短。
func normalizePersonName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if utf8.RuneCountInString(trimmed) > maxPersonNameLength {
		return "", newError(ErrPersonInvalid, "人物名称过长", map[string]any{"maxLength": maxPersonNameLength})
	}
	return trimmed, nil
}

func validPersonGroupState(state string) bool {
	switch state {
	case personGroupStateCandidate, personGroupStateConfirmed, personGroupStateHidden, personGroupStateRejected:
		return true
	default:
		return false
	}
}

// ListAssetPeople 读出一张照片上认出来的人，供图片详情的「人物」一栏使用。
// 与 ListPeopleGroups 一致：还没分析过（或识别器尚未安装）时返回空列表，
// 「这张照片上没有识别到人」不是错误。
func (m *Manager) ListAssetPeople(assetID AssetID) ([]AssetPersonDTO, error) {
	session, err := m.requireAvailableSession()
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(string(assetID)) == "" {
		return nil, newError(ErrAssetNotFound, "资产标识无效", nil)
	}
	target, err := session.store.faceIndexTarget(session.ctx)
	if err != nil {
		if errors.Is(err, errFaceModelNotInstalled) {
			return []AssetPersonDTO{}, nil
		}
		return nil, err
	}
	rows, err := session.store.peopleForAsset(session.ctx, assetID, target.ModelID, target.ModelVersion)
	if err != nil {
		return nil, err
	}
	people := make([]AssetPersonDTO, 0, len(rows))
	for _, row := range rows {
		person := AssetPersonDTO{
			PersonID:     row.PersonID,
			Name:         row.Name,
			State:        row.State,
			FaceID:       row.FaceID,
			Confidence:   row.Confidence,
			Quality:      row.Quality,
			Membership:   row.Membership,
			AssetID:      assetID,
			modifiedAtNS: row.ModifiedAtNS,
			byteSize:     row.ByteSize,
		}
		person.URL = faceCropURL(session.manifest.LibraryID, person.FaceID, assetID, row.ModifiedAtNS, row.ByteSize)
		people = append(people, person)
	}
	return people, nil
}

// PeopleIndexScope 限定一次人物分析的范围：整库、指定照片、或某个文件夹
// （含子文件夹）。Kind 为空等价于 all。
type PeopleIndexScope struct {
	Kind     string    `json:"kind,omitempty"`
	AssetIDs []AssetID `json:"assetIds,omitempty"`
	Folder   string    `json:"folder,omitempty"`
}

// StartPeopleIndex 按范围启动（或续跑）人物分析。范围只影响这次遍历哪些照片，
// 增量语义不变：已入库且没变过的照片照样跳过。
func (m *Manager) StartPeopleIndex(scope PeopleIndexScope) (FaceIndexStatus, error) {
	filter, err := normalizePeopleIndexScope(scope)
	if err != nil {
		return m.FaceIndex(), err
	}
	return m.startFaceIndex(filter)
}

// PeopleIndexStatus 返回最近一次人物分析的状态快照。
func (m *Manager) PeopleIndexStatus() FaceIndexStatus {
	return m.FaceIndex()
}

// maybeAutoAnalyzePeople 在扫描结束后（设置里打开了「导入后自动分析人物」时）
// 异步启动一次人物分析。识别器还没下载就静默跳过：设置页负责引导下载，扫描
// 收尾不该弹错误。
func (m *Manager) maybeAutoAnalyzePeople(session *librarySession) {
	preferences, err := m.preferences.Get()
	if err != nil {
		log.Printf("[local-library] auto people analysis skipped: %v", err)
		return
	}
	if !preferences.ShouldAutoAnalyzePeople() {
		return
	}
	if _, err := session.store.faceIndexTarget(session.ctx); err != nil {
		if !errors.Is(err, errFaceModelNotInstalled) {
			log.Printf("[local-library] auto people analysis unavailable: %v", err)
		}
		return
	}
	// 放进 worker：扫描收尾必须立刻返回，分析在后台跑（且可被取消）。
	session.startWorker(func() {
		if _, err := m.StartPeopleIndex(PeopleIndexScope{}); err != nil {
			log.Printf("[local-library] auto people analysis failed: %v", err)
		}
	})
}

// fillPersonGroupCoverURL 补上分组的封面地址。封面脸被移出/资产被删时不拼 URL：
// 前端拿到空串就显示占位图，而不是一个必然 404 的地址。
func fillPersonGroupCoverURL(libraryID LibraryID, group *PersonGroupDTO) {
	if group.CoverFaceID == "" || group.CoverAssetID == "" {
		return
	}
	group.CoverURL = faceCropURL(libraryID, group.CoverFaceID, group.CoverAssetID, group.coverModifiedAtNS, group.coverByteSize)
}

// fillPersonFaceURL 补上一条人脸的裁剪图地址。
func fillPersonFaceURL(libraryID LibraryID, face *PersonFaceDTO) {
	if face.FaceID == "" {
		return
	}
	face.URL = faceCropURL(libraryID, face.FaceID, face.AssetID, face.modifiedAtNS, face.byteSize)
}
