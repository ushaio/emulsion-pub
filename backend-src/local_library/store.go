package local_library

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

// currentSchemaVersion 只在"这个版本改变了库结构"时才涨。migrate() 每次开库都
// 无条件执行（openStore 里直接调，见 store.go:150），所以老库本来也会补出新表；
// 涨号的真正作用是让 needsMigration（version < currentSchemaVersion）为真，从而
// 走升级前自动备份那条路径（store.go:130 的 createUpgradeBackup）。反过来说，
// 不涨号就不会备份——所以加了表/列就必须涨。
//
// 27：结构没变，但色卡提取算法变了（数量自适应 3–7，见 dominantColorVersion）。
// 涨号让老库在升级前先备份一次——这次升级会逐条重写全库色卡，属于"值得先备份"
// 的数据级变更；重算本身由 assets.dominant_colors_version 逐条驱动，不靠这个号。
const currentSchemaVersion = 27

// sqliteBatchParameters caps how many bound parameters a generated statement
// uses. SQLITE_MAX_VARIABLE_NUMBER defaults to 32766 in modern SQLite; staying
// well below that keeps generated IN (...) filters safe.
const sqliteBatchParameters = 500

var createUpgradeBackup = func(ctx context.Context, root string, db *sql.DB, fromVersion int) error {
	_, err := createBackupFile(ctx, root, BackupKindUpgrade, db, backupParams{schemaVersion: fromVersion})
	return err
}

type store struct {
	db       *sql.DB
	upsertMu sync.Mutex
	// derivatives keeps thumbnail/preview bookkeeping in its own database file
	// so cache writes never take the library.db write lock.
	derivatives *derivativeStore
	// searchFlushMu serializes the batched FTS flush; the dirty queue itself is
	// maintained by triggers inside the normal write transactions.
	searchFlushMu sync.Mutex
	// readOnly marks a store opened through `openStore`'s read-only sibling
	// (library_search.go): cross-library AI queries may read a library that has
	// not been upgraded yet. Such a handle must never write, so the FTS flush is
	// skipped and only pure read queries are used on it.
	readOnly bool
}

type indexedFile struct {
	ID             AssetID
	RelativePath   string
	PathKey        string
	FolderPath     string
	FileName       string
	Extension      string
	Format         string
	MimeType       string
	ByteSize       int64
	ModifiedAtNS   int64
	DurationMS     int64
	Width          int
	Height         int
	Orientation    int
	IsAnimated     bool
	FrameCount     int
	CapturedAt     *time.Time
	PreviewStatus  string
	PreviewError   string
	MetadataStatus string
	DominantColors []string
	EXIF           exifMetadata
	// LivePhoto describes the embedded motion-video segment, if any. A
	// non-empty descriptor means the asset is a Live Photo / Motion Photo
	// and the paired video can be served via /__local-library/livephoto/<id>.
	LivePhoto livePhotoDescriptor
}

type unchangedAsset struct {
	ID                    AssetID
	PreviewStatus         string
	DominantColors        string
	DominantColorsVersion int
	IsLivePhoto           bool
	LivePhotoVideoLength  sql.NullInt64
}

func openStore(root string) (*store, error) {
	return openStoreWithMigration(root, nil, false)
}

func openStoreForUse(root string) (*store, error) {
	return openStoreWithMigration(root, nil, true)
}

func openStoreWithMigration(root string, migrateStore func(*store) error, rejectMigration bool) (*store, error) {
	dbPath := internalPath(root, "library.db")
	// Acquire the WAL write reservation when a transaction begins. Deferred
	// transactions can read an old snapshot and then fail with SQLITE_BUSY_SNAPSHOT
	// (517) when thumbnail workers commit before the scanner starts writing.
	//
	// cache_size is negative to express KiB instead of pages: 32 MiB of page
	// cache keeps the assets/folders b-trees resident while a large library is
	// indexed. temp_store=MEMORY keeps the sorter and the FTS merge scratch off
	// disk, and a larger wal_autocheckpoint stops the bulk import from
	// checkpointing every few hundred pages.
	dsn := "file:" + filepath.ToSlash(dbPath) +
		"?_pragma=foreign_keys(1)&_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)" +
		"&_pragma=cache_size(-32768)&_pragma=temp_store(2)&_pragma=wal_autocheckpoint(4000)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// Keep one SQLite connection per local library. The modernc driver keeps
	// connection-local pager/cache state; several connections opening a large
	// WAL database at once can surface SQLITE_CANTOPEN with a misleading
	// "out of memory" message on Windows.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	version, needsMigration, err := readStoreSchemaVersion(db)
	if err != nil {
		db.Close()
		return nil, err
	}
	if rejectMigration && needsMigration {
		db.Close()
		return nil, newError(ErrLibraryUpgradeRequired, "本地资源库需要升级数据库后才能使用", map[string]any{
			"path":           root,
			"currentVersion": version,
			"targetVersion":  currentSchemaVersion,
		})
	}
	if needsMigration {
		if err := createUpgradeBackup(context.Background(), root, db, version); err != nil {
			db.Close()
			return nil, fmt.Errorf("create pre-upgrade backup: %w", err)
		}
		if err := pruneBackups(root, BackupKindUpgrade, upgradeBackupRetention); err != nil {
			db.Close()
			return nil, fmt.Errorf("prune pre-upgrade backups: %w", err)
		}
	}
	s := &store{db: db}
	cache, err := openDerivativeStore(root)
	if err != nil {
		db.Close()
		return nil, fmt.Errorf("open derivative cache: %w", err)
	}
	s.derivatives = cache
	if migrateStore == nil {
		migrateStore = func(store *store) error { return store.migrate() }
	}
	if err := migrateStore(s); err != nil {
		_ = cache.Close()
		_ = db.Close()
		if needsMigration {
			if restoreErr := restoreLatestBackupFile(root, BackupKindUpgrade, dbPath); restoreErr != nil {
				return nil, fmt.Errorf("migrate local library: %v; restore pre-upgrade backup: %w", err, restoreErr)
			}
		}
		return nil, err
	}
	return s, nil
}

func databaseNeedsMigration(db *sql.DB) (bool, error) {
	_, needsMigration, err := readStoreSchemaVersion(db)
	return needsMigration, err
}

func inspectStoreUpgrade(root string) (LibraryUpgradeInfo, error) {
	clean, err := cleanRoot(root)
	if err != nil {
		return LibraryUpgradeInfo{}, err
	}
	dbPath := internalPath(clean, "library.db")
	dsn := "file:" + filepath.ToSlash(dbPath) + "?mode=ro&_pragma=busy_timeout(5000)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return LibraryUpgradeInfo{}, err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.Ping(); err != nil {
		return LibraryUpgradeInfo{}, err
	}
	version, needsMigration, err := readStoreSchemaVersion(db)
	if err != nil {
		return LibraryUpgradeInfo{}, err
	}
	return LibraryUpgradeInfo{
		RootPath:       clean,
		CurrentVersion: version,
		TargetVersion:  currentSchemaVersion,
		Required:       needsMigration,
	}, nil
}

func readStoreSchemaVersion(db *sql.DB) (int, bool, error) {
	var userTableCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).Scan(&userTableCount); err != nil {
		return 0, false, err
	}
	if userTableCount == 0 {
		return 0, false, nil
	}
	var hasMetaTable int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='library_meta'`).Scan(&hasMetaTable); err != nil {
		return 0, false, err
	}
	if hasMetaTable == 0 {
		return 0, true, nil
	}
	var rawVersion string
	if err := db.QueryRow(`SELECT value FROM library_meta WHERE key='schema_version'`).Scan(&rawVersion); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, true, nil
		}
		return 0, false, err
	}
	version, err := strconv.Atoi(rawVersion)
	if err != nil || version < 0 {
		return 0, false, fmt.Errorf("invalid local library schema version %q", rawVersion)
	}
	if version > currentSchemaVersion {
		return version, false, fmt.Errorf("local library schema version %d is newer than supported version %d", version, currentSchemaVersion)
	}
	hasLegacyCloudURL, err := tableHasColumn(db, "assets", "cloud_url")
	if err != nil {
		return 0, false, err
	}
	return version, version < currentSchemaVersion || hasLegacyCloudURL, nil
}

func tableHasColumn(queryer interface {
	Query(string, ...any) (*sql.Rows, error)
}, table, column string) (bool, error) {
	rows, err := queryer.Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, dataType string
		var notNull, primaryKey int
		var defaultValue any
		if err := rows.Scan(&cid, &name, &dataType, &notNull, &defaultValue, &primaryKey); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	if err := rows.Err(); err != nil {
		return false, err
	}
	return false, nil
}

func (s *store) Close() error {
	var cacheErr error
	if s.derivatives != nil {
		cacheErr = s.derivatives.Close()
	}
	if err := s.db.Close(); err != nil {
		return err
	}
	return cacheErr
}

func addColumnIfMissing(tx *sql.Tx, table, column, definition string) error {
	rows, err := tx.Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		return err
	}
	found := false
	for rows.Next() {
		var cid int
		var name, dataType string
		var notNull, primaryKey int
		var defaultValue any
		if err := rows.Scan(&cid, &name, &dataType, &notNull, &defaultValue, &primaryKey); err != nil {
			_ = rows.Close()
			return err
		}
		if name == column {
			found = true
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if found {
		return nil
	}
	_, err = tx.Exec(`ALTER TABLE ` + table + ` ADD COLUMN ` + column + ` ` + definition)
	return err
}

func (s *store) migrate() error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS library_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS folders (
            id TEXT PRIMARY KEY, parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
            relative_path TEXT NOT NULL, path_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
            availability TEXT NOT NULL DEFAULT 'active' CHECK(availability IN ('active','missing','trashed')),
            discovered_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        )`,
		`CREATE TABLE IF NOT EXISTS assets (
	            local_id INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
            relative_path TEXT NOT NULL, path_key TEXT NOT NULL UNIQUE, file_name TEXT NOT NULL,
            extension TEXT NOT NULL, format TEXT NOT NULL, mime_type TEXT NOT NULL,
            byte_size INTEGER NOT NULL, modified_at_ns INTEGER NOT NULL, width INTEGER NOT NULL DEFAULT 0,
            height INTEGER NOT NULL DEFAULT 0, orientation INTEGER NOT NULL DEFAULT 1,
            is_animated INTEGER NOT NULL DEFAULT 0, frame_count INTEGER NOT NULL DEFAULT 1,
            availability TEXT NOT NULL DEFAULT 'active' CHECK(availability IN ('active','missing','trashed')),
            preview_status TEXT NOT NULL DEFAULT 'pending', preview_error TEXT NOT NULL DEFAULT '', metadata_status TEXT NOT NULL DEFAULT 'pending',
            display_title TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
            rating INTEGER NOT NULL DEFAULT 0 CHECK(rating BETWEEN 0 AND 5), color_label TEXT NOT NULL DEFAULT '',
            dominant_colors TEXT NOT NULL DEFAULT '[]',
            is_favorite INTEGER NOT NULL DEFAULT 0, captured_at INTEGER,
            discovered_at INTEGER NOT NULL, technical_updated_at INTEGER NOT NULL,
            scan_token TEXT NOT NULL DEFAULT '', trash_entry_id TEXT,
		    cloud_photo_id TEXT,
		    cloud_storage_source_id TEXT, cloud_storage_plugin_id TEXT,
		    cloud_path TEXT, cloud_thumb_path TEXT, cloud_url_type TEXT,
		    cloud_remote_updated_at INTEGER, cloud_sync_state TEXT, cloud_sync_error TEXT,
		    cloud_linked_at INTEGER
	        )`,
		`CREATE TABLE IF NOT EXISTS asset_live_photos (
			    asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
			    is_live_photo INTEGER NOT NULL DEFAULT 0,
			    video_mime TEXT NOT NULL DEFAULT '',
			    video_length INTEGER NOT NULL DEFAULT 0
		        )`,
		// asset_clips stores logical media segments (mark-in / mark-out points)
		// of playable assets. A clip is a database record only — exporting it to
		// a real file is an explicit user action.
		`CREATE TABLE IF NOT EXISTS asset_clips (
			    id TEXT PRIMARY KEY,
			    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
			    title TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
			    start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
			    color_label TEXT NOT NULL DEFAULT '', rating INTEGER NOT NULL DEFAULT 0 CHECK(rating BETWEEN 0 AND 5),
			    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
		        )`,
		// M019: asset_derivations records that one asset was produced from
		// another (AI repaint today, crop/upscale later) without ever touching
		// either file. ON DELETE CASCADE on both columns is the whole lifecycle:
		// dropping the derived asset removes its edge, and dropping the source
		// removes the edge but keeps the derived asset, which the user may
		// already treat as an ordinary photo. UNIQUE(asset_id) keeps one origin
		// per generated asset, while a source can have many generations.
		`CREATE TABLE IF NOT EXISTS asset_derivations (
			    id TEXT PRIMARY KEY,
			    asset_id TEXT NOT NULL UNIQUE REFERENCES assets(id) ON DELETE CASCADE,
			    source_asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
			    kind TEXT NOT NULL DEFAULT 'repaint',
			    provider TEXT NOT NULL DEFAULT '',
			    model TEXT NOT NULL DEFAULT '',
			    prompt TEXT NOT NULL DEFAULT '',
			    image_size TEXT NOT NULL DEFAULT '',
			    created_at INTEGER NOT NULL
		        )`,
		// M020: face_models is the audit record of the installed face pipeline
		// models, one row per slot (yunet / sface). The face vectors live in
		// asset_faces keyed by (model_id, model_version), so rewriting a row
		// here is what makes "model changed → analyse again" work without ever
		// touching the vectors themselves. License and source are stored next to
		// the hash so the About page and a compliance audit can read the
		// database instead of the model directory.
		`CREATE TABLE IF NOT EXISTS face_models (
			    id TEXT PRIMARY KEY,
			    version TEXT NOT NULL,
			    kind TEXT NOT NULL,
			    file TEXT NOT NULL,
			    license TEXT NOT NULL DEFAULT '',
			    license_url TEXT NOT NULL DEFAULT '',
			    source TEXT NOT NULL DEFAULT '',
			    sha256 TEXT NOT NULL,
			    size_bytes INTEGER NOT NULL,
			    installed_at INTEGER NOT NULL
		        )`,
		// M023: embedding_models is the same audit record as face_models, one row
		// per installed encoder file (text tower, vision encoder, tokenizer, ...).
		// The vector space is defined by the whole declaration rather than by one
		// slot, but the mechanism is identical: rewriting a row here is what makes
		// "model changed → encode again" work without touching stored vectors,
		// and license/source stay next to the hash for compliance auditing.
		`CREATE TABLE IF NOT EXISTS embedding_models (
			    id TEXT PRIMARY KEY,
			    version TEXT NOT NULL,
			    kind TEXT NOT NULL,
			    file TEXT NOT NULL,
			    license TEXT NOT NULL DEFAULT '',
			    license_url TEXT NOT NULL DEFAULT '',
			    source TEXT NOT NULL DEFAULT '',
			    sha256 TEXT NOT NULL,
			    size_bytes INTEGER NOT NULL,
			    installed_at INTEGER NOT NULL
		        )`,
		// M021: face_index_status answers "have we analysed this photo with this
		// model", asset_faces answers "what did we find". Keeping them apart is
		// what lets "analysed fine, zero faces" stay distinguishable from
		// "analysis failed" (design §3.1). content_hash is the second half of
		// the skip gate: (file_size, mtime) settles most calls without hashing,
		// and when a file was re-written with identical bytes the hash still
		// matches, so the stored faces survive instead of being rebuilt.
		`CREATE TABLE IF NOT EXISTS face_index_status (
			    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
			    model_id TEXT NOT NULL,
			    model_version TEXT NOT NULL,
			    content_hash TEXT NOT NULL DEFAULT '',
			    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','failed','skipped')),
			    face_count INTEGER NOT NULL DEFAULT 0,
			    error_text TEXT NOT NULL DEFAULT '',
			    file_size INTEGER NOT NULL DEFAULT 0,
			    file_mtime INTEGER NOT NULL DEFAULT 0,
			    indexed_at INTEGER NOT NULL DEFAULT 0,
			    updated_at INTEGER NOT NULL DEFAULT 0,
			    PRIMARY KEY (asset_id, model_id, model_version)
		        )`,
		// embedding is 128 × float32 little-endian. Vectors are only ever
		// compared inside one (model_id, model_version) pair -- that pair is the
		// vector space, which is why the index is keyed by it too.
		`CREATE TABLE IF NOT EXISTS asset_faces (
			    face_id TEXT PRIMARY KEY,
			    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
			    model_id TEXT NOT NULL,
			    model_version TEXT NOT NULL,
			    bbox_x REAL NOT NULL DEFAULT 0, bbox_y REAL NOT NULL DEFAULT 0,
			    bbox_w REAL NOT NULL DEFAULT 0, bbox_h REAL NOT NULL DEFAULT 0,
			    landmarks_json TEXT NOT NULL DEFAULT '[]',
			    confidence REAL NOT NULL DEFAULT 0,
			    quality TEXT NOT NULL DEFAULT 'standard' CHECK(quality IN ('low','standard','skipped')),
			    embedding BLOB NOT NULL,
			    created_at INTEGER NOT NULL
		        )`,
		`CREATE INDEX IF NOT EXISTS idx_asset_faces_asset ON asset_faces(asset_id, model_id, model_version)`,
		`CREATE INDEX IF NOT EXISTS idx_asset_faces_model ON asset_faces(model_id, model_version, quality)`,
		// M022: person_groups holds one row per person the clustering pass found
		// inside one vector space (model_id + model_version, design §4.4), and
		// person_group_faces maps faces onto those groups. face_id is UNIQUE
		// because a face belongs to exactly one person: that is what makes "not
		// this person" a tombstone (membership 'manual' + source 'excluded')
		// rather than a delete, so a rebuild cannot resurrect the correction.
		// A row with state 'candidate' is rebuilt from scratch on every pass;
		// confirmed/hidden/rejected rows and manual memberships are left alone.
		`CREATE TABLE IF NOT EXISTS person_groups (
			    person_id TEXT PRIMARY KEY,
			    model_id TEXT NOT NULL,
			    model_version TEXT NOT NULL,
			    name TEXT NOT NULL DEFAULT '',
			    cover_face_id TEXT NOT NULL DEFAULT '',
			    state TEXT NOT NULL DEFAULT 'candidate' CHECK(state IN ('candidate','confirmed','hidden','rejected')),
			    created_at INTEGER NOT NULL,
			    updated_at INTEGER NOT NULL
		        )`,
		`CREATE INDEX IF NOT EXISTS idx_person_groups_model ON person_groups(model_id, model_version, state)`,
		`CREATE TABLE IF NOT EXISTS person_group_faces (
			    person_id TEXT NOT NULL REFERENCES person_groups(person_id) ON DELETE CASCADE,
			    face_id TEXT NOT NULL UNIQUE,
			    membership TEXT NOT NULL DEFAULT 'automatic' CHECK(membership IN ('automatic','manual')),
			    source TEXT NOT NULL DEFAULT 'automatic',
			    created_at INTEGER NOT NULL,
			    PRIMARY KEY (person_id, face_id)
		        )`,
		`CREATE TABLE IF NOT EXISTS exif (
            asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
            camera_make TEXT NOT NULL DEFAULT '', camera_model TEXT NOT NULL DEFAULT '', lens_model TEXT NOT NULL DEFAULT '',
            iso INTEGER, aperture REAL, shutter_seconds REAL, focal_length_mm REAL,
            latitude REAL, longitude REAL, raw_json TEXT NOT NULL DEFAULT ''
        )`,
		`CREATE TABLE IF NOT EXISTS geocoded_locations (
            latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
            longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
            language TEXT NOT NULL CHECK(language IN ('zh', 'en')),
            formatted TEXT NOT NULL CHECK(length(trim(formatted)) > 0),
            result_type TEXT NOT NULL, distance REAL NOT NULL,
            country TEXT NOT NULL, country_code TEXT NOT NULL, state TEXT NOT NULL,
            county TEXT NOT NULL, city TEXT NOT NULL, district TEXT NOT NULL, suburb TEXT NOT NULL,
            street TEXT NOT NULL, house_number TEXT NOT NULL, postcode TEXT NOT NULL,
            attribution TEXT NOT NULL, attribution_url TEXT NOT NULL, fetched_at INTEGER NOT NULL,
            PRIMARY KEY(latitude, longitude, language)
        )`,
		`CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, progress_current INTEGER NOT NULL DEFAULT 0,
            progress_total INTEGER, checkpoint_json TEXT NOT NULL DEFAULT '{}', error_json TEXT NOT NULL DEFAULT '{}',
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        )`,
		`CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, color TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS asset_tags (asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY(asset_id, tag_id))`,
		`CREATE TABLE IF NOT EXISTS collection_groups (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES collection_groups(id) ON DELETE CASCADE, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0)`,
		`CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, group_id TEXT REFERENCES collection_groups(id) ON DELETE SET NULL, name TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS collection_assets (collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, added_at INTEGER NOT NULL, PRIMARY KEY(collection_id, asset_id))`,
		`CREATE TABLE IF NOT EXISTS trash_entries (
            id TEXT PRIMARY KEY, asset_id TEXT REFERENCES assets(id) ON DELETE CASCADE,
            folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
            entry_kind TEXT NOT NULL DEFAULT 'asset', original_path TEXT NOT NULL,
            payload_relative_path TEXT NOT NULL UNIQUE, state TEXT NOT NULL,
            total_bytes INTEGER NOT NULL, managed_asset_count INTEGER NOT NULL DEFAULT 0,
            other_file_count INTEGER NOT NULL DEFAULT 0, directory_count INTEGER NOT NULL DEFAULT 0,
            trashed_at INTEGER NOT NULL
        )`,
		`CREATE INDEX IF NOT EXISTS idx_assets_availability_discovered ON assets(availability, discovered_at DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_assets_folder_name ON assets(folder_id, file_name COLLATE NOCASE, id)`,
		`CREATE INDEX IF NOT EXISTS idx_assets_modified ON assets(availability, modified_at_ns DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_assets_favorite ON assets(availability, is_favorite, discovered_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_assets_rating ON assets(availability, rating DESC, id DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_asset_live_photos_live ON asset_live_photos(is_live_photo, asset_id)`,
		`CREATE INDEX IF NOT EXISTS idx_asset_clips_asset ON asset_clips(asset_id, start_ms)`,
		`CREATE INDEX IF NOT EXISTS idx_asset_derivations_source ON asset_derivations(source_asset_id, created_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id, name COLLATE NOCASE)`,
		`CREATE INDEX IF NOT EXISTS idx_asset_tags_tag_asset ON asset_tags(tag_id, asset_id)`,
		`CREATE INDEX IF NOT EXISTS idx_collection_assets_asset_collection ON collection_assets(asset_id, collection_id)`,
		`CREATE INDEX IF NOT EXISTS idx_collection_groups_parent_position ON collection_groups(parent_id, position, name COLLATE NOCASE)`,
		`CREATE INDEX IF NOT EXISTS idx_collections_group_position ON collections(group_id, position, name COLLATE NOCASE)`,
		// M024: asset_embeddings 存向量本身，asset_embedding_status 存"这一轮
		// 有没有编过、用的是什么输入"。两张表而不是给 assets 加列，理由与人脸
		// 完全一致（asset_faces / face_index_status 同样是分表）：一张照片要在
		// 多个向量空间里各有一行状态，而"编好了""编好了但输入变了""编失败了"
		// 这三种状态由一张宽表上的单列表达会互相覆盖。content_hash 是跳过门的
		// 第二级——文本路径的输入来自 display_title/file_name/notes，改这些列
		// 不会动文件的 mtime，所以对文本只有 hash 是诚实的判据。
		`CREATE TABLE IF NOT EXISTS asset_embeddings (
			    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
			    model_id TEXT NOT NULL,
			    model_version TEXT NOT NULL,
			    dim INTEGER NOT NULL,
			    embedding BLOB NOT NULL,
			    created_at INTEGER NOT NULL,
			    PRIMARY KEY (asset_id, model_id, model_version)
		        )`,
		// 向量只在同一 (model_id, model_version) 内比较——这个二元组就是向量
		// 空间。variant/revision/grid/dim 任一变化都写进 model_version 的派生串，
		// 于是换档不会污染旧空间，KNN 也绝不会混用两个空间的向量。
		`CREATE INDEX IF NOT EXISTS idx_asset_embeddings_model ON asset_embeddings(model_id, model_version, dim)`,
		`CREATE TABLE IF NOT EXISTS asset_embedding_status (
			    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
			    model_id TEXT NOT NULL,
			    model_version TEXT NOT NULL,
			    content_hash TEXT NOT NULL DEFAULT '',
			    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','failed','skipped')),
			    dim INTEGER NOT NULL DEFAULT 0,
			    grid INTEGER NOT NULL DEFAULT 0,
			    error_text TEXT NOT NULL DEFAULT '',
			    file_size INTEGER NOT NULL DEFAULT 0,
			    file_mtime INTEGER NOT NULL DEFAULT 0,
			    indexed_at INTEGER NOT NULL DEFAULT 0,
			    updated_at INTEGER NOT NULL DEFAULT 0,
			    PRIMARY KEY (asset_id, model_id, model_version)
		        )`,
		`CREATE INDEX IF NOT EXISTS idx_asset_embedding_status_model ON asset_embedding_status(model_id, model_version, status)`,
	}
	// M014: relocate the regenerable derivative cache into derivatives.db before
	// the schema transaction. Two database files cannot share a transaction, so
	// the move is written to be idempotent and safe to retry.
	if s.derivatives != nil {
		if err := migrateDerivativesFromLibrary(context.Background(), s.db, s.derivatives); err != nil {
			return fmt.Errorf("migrate local library derivative cache: %w", err)
		}
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, statement := range statements {
		if _, err := tx.Exec(statement); err != nil {
			return fmt.Errorf("migrate local library: %w", err)
		}
	}
	var rawVersion string
	version := 0
	if err := tx.QueryRow(`SELECT value FROM library_meta WHERE key='schema_version'`).Scan(&rawVersion); err == nil {
		version, err = strconv.Atoi(rawVersion)
		if err != nil || version < 0 {
			return fmt.Errorf("invalid local library schema version %q", rawVersion)
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err := addColumnIfMissing(tx, "assets", "preview_error", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return fmt.Errorf("migrate local library preview error: %w", err)
	}
	if err := addColumnIfMissing(tx, "assets", "dominant_colors", "TEXT NOT NULL DEFAULT '[]'"); err != nil {
		return fmt.Errorf("migrate local library dominant colors: %w", err)
	}
	if err := addColumnIfMissing(tx, "assets", "cloud_photo_id", "TEXT"); err != nil {
		return fmt.Errorf("migrate local library cloud photo id: %w", err)
	}
	cloudColumns := []struct{ name, definition string }{
		{"cloud_storage_source_id", "TEXT"},
		{"cloud_storage_plugin_id", "TEXT"},
		{"cloud_path", "TEXT"},
		{"cloud_thumb_path", "TEXT"},
		{"cloud_url_type", "TEXT"},
		{"cloud_remote_updated_at", "INTEGER"},
		{"cloud_sync_state", "TEXT"},
		{"cloud_sync_error", "TEXT"},
		// When the asset was linked to its cloud copy. Distinct from
		// discovered_at (index entry time) and cloud_remote_updated_at (the
		// remote file's own mtime), so the "uploaded at" field matches what the
		// cloud panel reports for the same photo.
		{"cloud_linked_at", "INTEGER"},
	}
	for _, column := range cloudColumns {
		if err := addColumnIfMissing(tx, "assets", column.name, column.definition); err != nil {
			return fmt.Errorf("M010 add assets.%s: %w", column.name, err)
		}
	}
	// Records which revision of extractDominantColors produced the stored
	// palette. Existing rows default to 0, so the first scan after an algorithm
	// change re-extracts them instead of leaving a stale colour card in place.
	if err := addColumnIfMissing(tx, "assets", "dominant_colors_version", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("add assets.dominant_colors_version: %w", err)
	}
	if err := addColumnIfMissing(tx, "assets", "local_id", "INTEGER"); err != nil {
		return fmt.Errorf("M012 add assets.local_id: %w", err)
	}
	// M015: playable media carries a duration column. The media_kind
	// reclassification this migration used to perform is gone: a category is
	// derived from the extension now (see filetype.go), and M019 moves the
	// preview state those old rows still need.
	if err := addColumnIfMissing(tx, "assets", "duration_ms", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("M015 add assets.duration_ms: %w", err)
	}
	// M018: the preview extractor used to blind-scan a fixed prefix of a RAW
	// container, so every RAW larger than that prefix failed with "exceeds
	// preview scan limit" — leaving the row indexed, undisplayable, and, worst of
	// all, invisible to the scan: a row with a width and a terminal
	// preview_status is considered up to date, so it would never be looked at
	// again even though the extractor can now read it.
	//
	// The selector is the failure message rather than an extension list, because
	// that is precisely the set of rows this bug produced and it keeps the
	// migration valid for every affected format at once. It also cannot match
	// twice: a re-inspect either succeeds and clears the error, or fails for a
	// genuine reason and writes a different one.
	if _, err := tx.Exec(`UPDATE assets SET preview_status='pending', preview_error='', metadata_status='partial'
		WHERE preview_error LIKE '%exceeds preview scan limit%'`); err != nil {
		return fmt.Errorf("M018 requeue RAW previews that exceeded the old scan limit: %w", err)
	}
	// M019 (schema 25): assets.media_kind is gone. A file's category is derived
	// from its extension, so the column no longer has anything to keep in sync —
	// and, worse, it used to freeze a new format as a plain 'file' until a
	// migration rewrote it. Fold the one thing it still drove into
	// preview_status, clear the errors the preview-plugin gate used to leave
	// behind, then drop the column. Guarded on the column's presence, so an
	// already-migrated library skips the whole block.
	hasMediaKind, err := tableHasColumn(tx, "assets", "media_kind")
	if err != nil {
		return fmt.Errorf("M019 inspect assets.media_kind: %w", err)
	}
	if hasMediaKind {
		// A row indexed before its extension was playable still needs the
		// pending-poster state M015 used to write.
		if _, err := tx.Exec(`UPDATE assets SET preview_status='pending', preview_error='', metadata_status='partial'
			WHERE media_kind='file' AND lower(extension) IN (` + extensionLiterals(playableExtensionsList()) + `)`); err != nil {
			return fmt.Errorf("M019 requeue playable assets: %w", err)
		}
		// Same for still images: a renderer or RAW reader added after the row was
		// indexed means the row has never been measured or thumbnailed.
		if _, err := tx.Exec(`UPDATE assets SET preview_status='pending', preview_error='', metadata_status='partial'
			WHERE media_kind='file' AND lower(extension) IN (` + extensionLiterals(builtinImageExtensionsList()) + `)`); err != nil {
			return fmt.Errorf("M019 requeue image assets: %w", err)
		}
		// A format only a preview plugin can decode is a plain file while no
		// plugin claims it. Its row keeps the "install a plugin" error from before
		// the split; clearing it stops the message from being re-reported forever.
		if _, err := tx.Exec(`UPDATE assets SET preview_status='unavailable', preview_error=''
			WHERE lower(extension) IN (` + extensionLiterals(legacyPluginImageExtensions) + `)
			   OR preview_error LIKE '%image_preview_plugin_required%'`); err != nil {
			return fmt.Errorf("M019 clear preview-plugin errors: %w", err)
		}
		// SQLite refuses DROP COLUMN while a view names the column; the search
		// view is recreated by migrateAssetSearch a few statements below.
		if _, err := tx.Exec(`DROP VIEW IF EXISTS asset_search_source`); err != nil {
			return fmt.Errorf("M019 drop search view: %w", err)
		}
		if _, err := tx.Exec(`ALTER TABLE assets DROP COLUMN media_kind`); err != nil {
			return fmt.Errorf("M019 drop assets.media_kind: %w", err)
		}
	}
	// Keep the existing UUID as the stable public identity while assigning a
	// compact SQLite integer identity for local indexing and future joins.
	if _, err := tx.Exec(`UPDATE assets SET local_id=rowid WHERE local_id IS NULL`); err != nil {
		return fmt.Errorf("M012 backfill assets.local_id: %w", err)
	}
	if _, err := tx.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_assets_local_id ON assets(local_id)`); err != nil {
		return fmt.Errorf("M012 create assets.local_id index: %w", err)
	}
	if _, err := tx.Exec(`CREATE TRIGGER IF NOT EXISTS assets_assign_local_id
			AFTER INSERT ON assets
			WHEN NEW.local_id IS NULL
			BEGIN
				UPDATE assets
				SET local_id=COALESCE((SELECT MAX(local_id) FROM assets WHERE rowid<>NEW.rowid),0)+1
				WHERE rowid=NEW.rowid;
			END`); err != nil {
		return fmt.Errorf("M012 create assets.local_id trigger: %w", err)
	}
	hasLegacyCloudURL, err := tableHasColumn(tx, "assets", "cloud_url")
	if err != nil {
		return fmt.Errorf("inspect legacy assets.cloud_url: %w", err)
	}
	if hasLegacyCloudURL {
		if _, err := tx.Exec(`ALTER TABLE assets DROP COLUMN cloud_url`); err != nil {
			return fmt.Errorf("M009 drop assets.cloud_url: %w", err)
		}
	}
	version = currentSchemaVersion
	if _, err := tx.Exec(`CREATE INDEX IF NOT EXISTS idx_assets_cloud_photo ON assets(cloud_photo_id)`); err != nil {
		return fmt.Errorf("migrate local library cloud photo index: %w", err)
	}
	if _, err := tx.Exec(`CREATE INDEX IF NOT EXISTS idx_assets_cloud_source ON assets(cloud_storage_source_id)`); err != nil {
		return fmt.Errorf("M010 create cloud source index: %w", err)
	}
	trashColumns := []struct{ name, definition string }{
		{"folder_id", "TEXT REFERENCES folders(id) ON DELETE SET NULL"},
		{"entry_kind", "TEXT NOT NULL DEFAULT 'asset'"},
		{"managed_asset_count", "INTEGER NOT NULL DEFAULT 0"},
		{"other_file_count", "INTEGER NOT NULL DEFAULT 0"},
		{"directory_count", "INTEGER NOT NULL DEFAULT 0"},
	}
	for _, column := range trashColumns {
		if err := addColumnIfMissing(tx, "trash_entries", column.name, column.definition); err != nil {
			return fmt.Errorf("migrate local library trash entries: %w", err)
		}
	}
	if _, err := tx.Exec(`UPDATE trash_entries SET entry_kind='asset',managed_asset_count=1 WHERE entry_kind IS NULL OR entry_kind=''`); err != nil {
		return err
	}
	// 文件夹「排除」标记：标记挂在 folders 行上，所以改名 / 移动之后依然有效（行身份不变，
	// path_key 就地改写）。这里刻意不 bump currentSchemaVersion——migrate() 每次开库都会执行，
	// addColumnIfMissing 幂等，为单独一列让所有既有库走一遍升级备份与升级确认并不划算。
	if err := addColumnIfMissing(tx, "folders", "excluded", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("migrate local library folder exclusion: %w", err)
	}
	// M014: the search index is keyed by assets.local_id (the FTS rowid) instead
	// of an UNINDEXED asset_id column, so maintenance is a rowid lookup rather
	// than a full scan of the index.
	if err := migrateAssetSearch(tx); err != nil {
		return fmt.Errorf("migrate local library search index: %w", err)
	}
	// embedding 从插件改成随包 worker，引擎名也从 `emulsion-embedding` 变成了模型名。
	// 不 bump currentSchemaVersion 的理由同上：migrate() 每次开库都执行，这一步幂等。
	if err := migrateEmbeddingModelID(tx); err != nil {
		return fmt.Errorf("migrate local library embedding model id: %w", err)
	}
	if _, err := tx.Exec(`INSERT INTO library_meta(key,value) VALUES('schema_version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, strconv.Itoa(currentSchemaVersion)); err != nil {
		return err
	}
	return tx.Commit()
}

func unixMillis(t time.Time) int64 { return t.UTC().UnixMilli() }
func timeFromMillis(value sql.NullInt64) *time.Time {
	if !value.Valid {
		return nil
	}
	t := time.UnixMilli(value.Int64).UTC()
	return &t
}

func (s *store) ensureFolder(ctx context.Context, relative string) (*string, error) {
	s.upsertMu.Lock()
	defer s.upsertMu.Unlock()
	return ensureFolderWith(ctx, s.db, relative)
}

func ensureFolderWith(ctx context.Context, executor interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, relative string) (*string, error) {
	if relative == "" {
		return nil, nil
	}
	normalized, key, err := normalizeRelative(relative)
	if err != nil {
		return nil, err
	}
	parts := strings.Split(string(normalized), "/")
	var parentID *string
	current := ""
	for _, part := range parts {
		if current == "" {
			current = part
		} else {
			current += "/" + part
		}
		_, currentKey, _ := normalizeRelative(current)
		var id string
		err := executor.QueryRowContext(ctx, `SELECT id FROM folders WHERE path_key=?`, currentKey).Scan(&id)
		if err == sql.ErrNoRows {
			id = newID()
			now := time.Now().UnixMilli()
			_, err = executor.ExecContext(ctx, `INSERT INTO folders(id,parent_id,relative_path,path_key,name,availability,discovered_at,updated_at) VALUES(?,?,?,?,?,'active',?,?)`, id, parentID, current, currentKey, part, now, now)
		} else if err == nil {
			_, err = executor.ExecContext(ctx, `UPDATE folders SET availability='active',updated_at=? WHERE id=?`, time.Now().UnixMilli(), id)
		}
		if err != nil {
			return nil, err
		}
		parentID = &id
	}
	_ = key
	return parentID, nil
}

func (s *store) upsertAsset(ctx context.Context, file indexedFile, scanToken string) (AssetID, bool, error) {
	s.upsertMu.Lock()
	defer s.upsertMu.Unlock()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", false, err
	}
	defer tx.Rollback()
	folderID, err := ensureFolderWith(ctx, tx, file.FolderPath)
	if err != nil {
		return "", false, err
	}
	now := time.Now().UTC().UnixMilli()
	var existingID, oldPreviewStatus, oldPreviewError, oldDominantColors string
	var oldSize, oldMtime int64
	err = tx.QueryRowContext(ctx, `SELECT id,byte_size,modified_at_ns,preview_status,preview_error,dominant_colors FROM assets WHERE path_key=?`, file.PathKey).
		Scan(&existingID, &oldSize, &oldMtime, &oldPreviewStatus, &oldPreviewError, &oldDominantColors)
	created := false
	capturedAt := nullableUnixMillis(file.CapturedAt)
	switch err {
	case sql.ErrNoRows:
		existingID = newID()
		created = true
		_, err = tx.ExecContext(ctx, `INSERT INTO assets(
		            id,folder_id,relative_path,path_key,file_name,extension,format,mime_type,byte_size,modified_at_ns,duration_ms,width,height,orientation,is_animated,frame_count,
		            availability,preview_status,preview_error,metadata_status,dominant_colors,captured_at,discovered_at,technical_updated_at,scan_token
					) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?)`,
			existingID, folderID, file.RelativePath, file.PathKey, file.FileName, file.Extension, file.Format, file.MimeType,
			file.ByteSize, file.ModifiedAtNS, file.DurationMS, file.Width, file.Height, normalizedOrientation(file.Orientation), file.IsAnimated, file.FrameCount,
			file.PreviewStatus, boundedError(file.PreviewError), file.MetadataStatus, encodeDominantColors(file.DominantColors), capturedAt, now, now, scanToken)
	case nil:
		previewStatus, previewError := file.PreviewStatus, boundedError(file.PreviewError)
		dominantColors := "[]"
		if oldSize == file.ByteSize && oldMtime == file.ModifiedAtNS && oldPreviewStatus == "ready" {
			previewStatus, previewError = oldPreviewStatus, oldPreviewError
			dominantColors = oldDominantColors
		}
		_, err = tx.ExecContext(ctx, `UPDATE assets SET folder_id=?,relative_path=?,file_name=?,extension=?,format=?,mime_type=?,byte_size=?,modified_at_ns=?,duration_ms=?,width=?,height=?,orientation=?,is_animated=?,frame_count=?,availability='active',preview_status=?,preview_error=?,metadata_status=?,dominant_colors=?,captured_at=?,technical_updated_at=?,scan_token=?,trash_entry_id=NULL WHERE id=?`,
			folderID, file.RelativePath, file.FileName, file.Extension, file.Format, file.MimeType, file.ByteSize, file.ModifiedAtNS, file.DurationMS,
			file.Width, file.Height, normalizedOrientation(file.Orientation), file.IsAnimated, file.FrameCount, previewStatus, previewError,
			file.MetadataStatus, dominantColors, capturedAt, now, scanToken, existingID)
	default:
		return "", false, err
	}
	if err != nil {
		return "", false, err
	}
	if err := upsertLivePhoto(ctx, tx, AssetID(existingID), file.LivePhoto); err != nil {
		return "", false, err
	}
	if err := upsertEXIF(ctx, tx, AssetID(existingID), file.EXIF); err != nil {
		return "", false, err
	}
	if err := tx.Commit(); err != nil {
		return "", false, err
	}
	return AssetID(existingID), created, nil
}

// touchUnchangedAsset confirms an unchanged path is still the active asset and
// stamps it with the current scan token. Called once per scanned file.
func (s *store) touchUnchangedAsset(ctx context.Context, pathKey string, byteSize, modifiedAtNS int64, scanToken string) (*unchangedAsset, error) {
	var item unchangedAsset
	err := s.db.QueryRowContext(ctx, `SELECT a.id,a.preview_status,a.dominant_colors,COALESCE(a.dominant_colors_version,0),COALESCE(lp.is_live_photo,0),lp.video_length
		FROM assets a LEFT JOIN asset_live_photos lp ON lp.asset_id=a.id
		WHERE a.path_key=? AND a.byte_size=? AND a.modified_at_ns=?`, pathKey, byteSize, modifiedAtNS).
		Scan(&item.ID, &item.PreviewStatus, &item.DominantColors, &item.DominantColorsVersion, &item.IsLivePhoto, &item.LivePhotoVideoLength)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_, err = s.db.ExecContext(ctx, `UPDATE assets SET availability='active',scan_token=?,trash_entry_id=NULL WHERE id=?`, scanToken, item.ID)
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func encodeDominantColors(colors []string) string {
	if colors == nil {
		return "[]"
	}
	b, err := json.Marshal(colors)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func normalizedOrientation(value int) int {
	if value < 1 || value > 8 {
		return 1
	}
	return value
}

func nullableUnixMillis(value *time.Time) any {
	if value == nil {
		return nil
	}
	return unixMillis(*value)
}

func upsertLivePhoto(ctx context.Context, tx *sql.Tx, id AssetID, desc livePhotoDescriptor) error {
	// Re-indexing replaces the source version. An incomplete probe must clear
	// any descriptor from the previous version and stay eligible for retry.
	if desc.VideoOffset <= 0 && !desc.Probed {
		_, err := tx.ExecContext(ctx, `DELETE FROM asset_live_photos WHERE asset_id=?`, id)
		return err
	}
	isLive, mime, length := 0, "", int64(-1)
	if desc.VideoOffset > 0 {
		isLive, mime, length = 1, desc.VideoMIME, desc.VideoLength
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO asset_live_photos(asset_id,is_live_photo,video_mime,video_length)
		VALUES(?,?,?,?) ON CONFLICT(asset_id) DO UPDATE SET
		is_live_photo=excluded.is_live_photo,video_mime=excluded.video_mime,video_length=excluded.video_length`, id, isLive, mime, length)
	return err
}

func upsertEXIF(ctx context.Context, tx *sql.Tx, id AssetID, metadata exifMetadata) error {
	if metadata.empty() {
		_, err := tx.ExecContext(ctx, `DELETE FROM exif WHERE asset_id=?`, id)
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO exif(
        asset_id,camera_make,camera_model,lens_model,iso,aperture,shutter_seconds,focal_length_mm,latitude,longitude,raw_json
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(asset_id) DO UPDATE SET
        camera_make=excluded.camera_make,camera_model=excluded.camera_model,lens_model=excluded.lens_model,
        iso=excluded.iso,aperture=excluded.aperture,shutter_seconds=excluded.shutter_seconds,
        focal_length_mm=excluded.focal_length_mm,latitude=excluded.latitude,longitude=excluded.longitude,raw_json=excluded.raw_json`,
		id, metadata.CameraMake, metadata.CameraModel, metadata.LensModel, metadata.ISO, metadata.Aperture,
		metadata.ShutterSeconds, metadata.FocalLengthMM, metadata.Latitude, metadata.Longitude, metadata.RawJSON)
	return err
}

// exifBackfillCandidate is an indexed asset whose file may still hold EXIF the
// index never recorded.
type exifBackfillCandidate struct {
	ID           AssetID
	RelativePath string
	Format       string
	Extension    string
}

// assetsMissingEXIF lists the active photo assets with no exif row. The row is
// the index's only evidence that EXIF was extracted, so "no row" conflates two
// different files: one that genuinely carries no EXIF, and one whose parse
// failed. Re-reading the file is the only way to tell them apart.
func (s *store) assetsMissingEXIF(ctx context.Context) ([]exifBackfillCandidate, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT a.id,a.relative_path,a.format,a.extension
		FROM assets a LEFT JOIN exif e ON e.asset_id=a.id
		WHERE a.availability='active' AND `+imageExtensionPredicate("a.extension")+` AND e.asset_id IS NULL
		ORDER BY a.relative_path`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	candidates := make([]exifBackfillCandidate, 0)
	for rows.Next() {
		var candidate exifBackfillCandidate
		if err := rows.Scan(&candidate.ID, &candidate.RelativePath, &candidate.Format, &candidate.Extension); err != nil {
			return nil, err
		}
		candidates = append(candidates, candidate)
	}
	return candidates, rows.Err()
}

// backfillAssetEXIF stores EXIF recovered outside the scan path. Orientation and
// capture time are written only when the file actually supplies them, so a
// re-read can never blank a value the scanner already stored; technical_updated_at
// moves only when one of those columns changes.
func (s *store) backfillAssetEXIF(ctx context.Context, id AssetID, metadata exifMetadata, orientation int, capturedAt *time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := upsertEXIF(ctx, tx, id, metadata); err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	if orientation >= 1 && orientation <= 8 {
		if _, err := tx.ExecContext(ctx, `UPDATE assets SET orientation=?,technical_updated_at=? WHERE id=?`, orientation, now, id); err != nil {
			return err
		}
	}
	if capturedAt != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE assets SET captured_at=?,technical_updated_at=? WHERE id=?`, nullableUnixMillis(capturedAt), now, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *store) markAssetMissingPath(ctx context.Context, pathKey string) (AssetID, bool, error) {
	var id string
	err := s.db.QueryRowContext(
		ctx,
		`UPDATE assets SET availability='missing',technical_updated_at=? WHERE path_key=? AND availability='active' RETURNING id`,
		time.Now().UnixMilli(),
		pathKey,
	).Scan(&id)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return AssetID(id), true, nil
}

func (s *store) finishScan(ctx context.Context, token string, relativePaths []string, syncFolders bool) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()

	missingResult, err := tx.ExecContext(ctx, `UPDATE assets SET availability='missing',technical_updated_at=? WHERE availability='active' AND scan_token<>?`, time.Now().UnixMilli(), token)
	if err != nil {
		return false, err
	}
	missingCount, err := missingResult.RowsAffected()
	if err != nil {
		return false, err
	}

	var deletedCount int64
	if syncFolders {
		if _, err := tx.ExecContext(ctx, `UPDATE folders SET availability='missing' WHERE availability='active'`); err != nil {
			return false, err
		}
		for _, relative := range relativePaths {
			if _, err := ensureFolderWith(ctx, tx, relative); err != nil {
				return false, err
			}
		}
		deletedResult, err := tx.ExecContext(ctx, `DELETE FROM folders WHERE availability='missing'`)
		if err != nil {
			return false, err
		}
		deletedCount, err = deletedResult.RowsAffected()
		if err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return missingCount > 0 || deletedCount > 0, nil
}

func (s *store) markUnseenMissing(ctx context.Context, token string) (bool, error) {
	return s.finishScan(ctx, token, nil, false)
}

func (s *store) counts(ctx context.Context) (active, missing, trashed int64, err error) {
	rows, err := s.db.QueryContext(ctx, `SELECT availability,COUNT(*) FROM assets GROUP BY availability`)
	if err != nil {
		return 0, 0, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var status string
		var count int64
		if err = rows.Scan(&status, &count); err != nil {
			return
		}
		switch status {
		case "active":
			active = count
		case "missing":
			missing = count
		case "trashed":
			trashed = count
		}
	}
	return
}

type cursorValue struct {
	Value string `json:"v"`
	ID    string `json:"id"`
}

func encodeCursor(value, id string) string {
	data, _ := json.Marshal(cursorValue{Value: value, ID: id})
	return base64.RawURLEncoding.EncodeToString(data)
}
func decodeCursor(value string) (cursorValue, error) {
	var c cursorValue
	data, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return c, err
	}
	err = json.Unmarshal(data, &c)
	return c, err
}

func queryPlaceholders(count int) string {
	if count <= 0 {
		return ""
	}
	return strings.TrimRight(strings.Repeat("?,", count), ",")
}

func normalizedFilterValues(values []string, lower bool) []string {
	seen := make(map[string]struct{}, len(values))
	items := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if lower {
			value = strings.ToLower(value)
		}
		if value == "" {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		items = append(items, value)
	}
	return items
}

func appendInFilter(where *[]string, args *[]any, expression string, values []string) {
	if len(values) == 0 {
		return
	}
	*where = append(*where, expression+" IN ("+queryPlaceholders(len(values))+")")
	for _, value := range values {
		*args = append(*args, value)
	}
}

// escapeLikePattern 让文件夹相对路径能安全地当 LIKE 前缀使用（% 与 _ 在路径里是普通字符）。
func escapeLikePattern(value string) string {
	return strings.NewReplacer("\\", "\\\\", "%", "\\%", "_", "\\_").Replace(value)
}

func buildAssetWhere(query AssetQuery, availability string, excludedFolders []string) ([]string, []any, error) {
	where := []string{"a.availability=?"}
	args := []any{availability}
	if search := buildAssetSearchQuery(query.Search); search != "" {
		// One FTS lookup for the whole query. The previous correlated EXISTS
		// re-evaluated the MATCH for every candidate asset row.
		where = append(where, `a.local_id IN (SELECT rowid FROM asset_search WHERE asset_search MATCH ?)`)
		args = append(args, search)
	}
	if ids := uniqueIDs(query.IDs); len(ids) > 0 {
		// 直接按标识取行：编辑器素材库的待传项在草稿里只留 assetId，
		// 恢复时用它一次换回原图路径与新鲜的缩略图 URL（缓存键随 mtime 变化）。
		where = append(where, "a.id IN ("+queryPlaceholders(len(ids))+")")
		for _, id := range ids {
			args = append(args, id)
		}
	}
	if query.Folder != "" || query.DirectFolderOnly {
		_, folderKey, err := normalizeRelative(query.Folder)
		if err != nil {
			return nil, nil, err
		}
		if query.DirectFolderOnly {
			where = append(where, "COALESCE(f.path_key,'')=?")
			args = append(args, folderKey)
		} else {
			where = append(where, "(f.path_key=? OR f.path_key LIKE ? ESCAPE '\\')")
			escaped := escapeLikePattern(folderKey)
			args = append(args, folderKey, escaped+"/%")
		}
	}
	if len(excludedFolders) > 0 {
		// 被「排除」的文件夹：它自己和整棵子树都不会被查询主动翻出来（列表、计数、查询令牌、
		// 关键词与语义检索的候选集都走这个 where，所以一处生效即全覆盖）。标记落在 folders
		// 行上，这里读到的 path_key 永远是改名 / 移动之后的最新相对路径。
		//
		// 但「排除」挡的是搜索与列表，不挡用户主动走进去：从左侧文件夹树点进被排除的文件夹
		// （或它下面的某个子目录）时，查询的 Folder 落在这棵子树里，此时必须放行，否则点进去
		// 会是一片空白。上级文件夹的列表里它依然不出现。
		_, targetKey, err := normalizeRelative(query.Folder)
		if err != nil {
			return nil, nil, err
		}
		predicates := make([]string, 0, len(excludedFolders))
		for _, key := range excludedFolders {
			if targetKey == key || strings.HasPrefix(targetKey, key+"/") {
				continue
			}
			predicates = append(predicates, "(COALESCE(f.path_key,'')=? OR COALESCE(f.path_key,'') LIKE ? ESCAPE '\\')")
			args = append(args, key, escapeLikePattern(key)+"/%")
		}
		if len(predicates) > 0 {
			where = append(where, "NOT ("+strings.Join(predicates, " OR ")+")")
		}
	}
	if query.FavoritesOnly {
		where = append(where, "a.is_favorite=1")
	}
	switch query.UploadStatus {
	case "uploaded":
		where = append(where, "a.cloud_photo_id IS NOT NULL AND a.cloud_photo_id!=''")
	case "not-uploaded":
		where = append(where, "(a.cloud_photo_id IS NULL OR a.cloud_photo_id='')")
	case "", "all":
	default:
		return nil, nil, newError(ErrInvalidPath, "不支持的上传状态筛选值", map[string]any{"uploadStatus": query.UploadStatus})
	}
	// VideoOnly takes precedence over PhotosOnly: the playable-media view is a
	// mutually exclusive category switch, and the photos-only default from the
	// asset grid must not empty out the video view. Both read the extension
	// whitelist rather than a stored column, so a newly recognised format shows
	// up without a migration.
	if query.VideoOnly {
		expr, playableArgs := extensionInSQL("a.extension", playableExtensionsList())
		where = append(where, expr)
		args = append(args, playableArgs...)
	} else if query.PhotosOnly {
		expr, imageArgs := extensionInSQL("a.extension", imageExtensions())
		where = append(where, expr)
		args = append(args, imageArgs...)
	}
	if query.LivePhotoOnly {
		where = append(where, "EXISTS (SELECT 1 FROM asset_live_photos lp WHERE lp.asset_id=a.id AND lp.is_live_photo=1)")
	}
	if query.WithClipsOnly {
		where = append(where, "EXISTS (SELECT 1 FROM asset_clips ac WHERE ac.asset_id=a.id)")
	}
	// 多个标签是「并且」而不是「或者」：每选一个标签都在同一批资产上再收窄一次，
	// 所以一条一个 EXISTS，而不是把标签塞进同一个 IN 子查询（那是「任一命中」）。
	// 搜索框允许提交库里不存在的标签名 —— 那种名字查不到任何行，结果自然为空。
	if ids := uniqueIDs(query.TagIDs); len(ids) > 0 {
		for _, id := range ids {
			where = append(where, "EXISTS (SELECT 1 FROM asset_tags qat WHERE qat.asset_id=a.id AND qat.tag_id=?)")
			args = append(args, id)
		}
	}
	for _, key := range normalizedFilterValues(query.TagNames, true) {
		where = append(where, "EXISTS (SELECT 1 FROM asset_tags qat JOIN tags qt ON qt.id=qat.tag_id WHERE qat.asset_id=a.id AND qt.name_key=?)")
		args = append(args, key)
	}
	if ids := uniqueIDs(query.CollectionIDs); len(ids) > 0 {
		where = append(where, "EXISTS (SELECT 1 FROM collection_assets qca WHERE qca.asset_id=a.id AND qca.collection_id IN ("+queryPlaceholders(len(ids))+"))")
		for _, id := range ids {
			args = append(args, id)
		}
	}
	// Person filter: a photo belongs to the person when at least one of its
	// faces is still a member of that group. Rows the user moved out keep the
	// face in the group as an 'excluded' tombstone, so they must not match, and
	// groups the user hid or rejected are not people any more either.
	if personID := strings.TrimSpace(query.PersonID); personID != "" {
		where = append(where, "EXISTS (SELECT 1 FROM person_group_faces pgf JOIN asset_faces paf ON paf.face_id=pgf.face_id JOIN person_groups pg ON pg.person_id=pgf.person_id WHERE pgf.person_id=? AND pgf.source<>? AND pg.state NOT IN ('hidden','rejected') AND paf.asset_id=a.id)")
		args = append(args, personID, personGroupSourceExcluded)
	}
	// 「未命名人物」是上面那条的并按：还没起名的分组在界面上是同一类（都叫「待命名」），
	// 因此不按分组 id 逐条列，而是一次取出所有未命名分组名下的人脸。判定与单分组一致 ——
	// 被移出分组的人脸（excluded 墓碑）不算，隐藏/拒绝的分组不算。
	if query.PersonUnnamed {
		where = append(where, "EXISTS (SELECT 1 FROM person_group_faces pgf JOIN asset_faces paf ON paf.face_id=pgf.face_id JOIN person_groups pg ON pg.person_id=pgf.person_id WHERE TRIM(pg.name)='' AND pgf.source<>? AND pg.state NOT IN ('hidden','rejected') AND paf.asset_id=a.id)")
		args = append(args, personGroupSourceExcluded)
	}
	if query.RatingMin != nil {
		if *query.RatingMin < 0 || *query.RatingMin > 5 {
			return nil, nil, newError(ErrInvalidPath, "评分必须在 0 到 5 之间", nil)
		}
		where = append(where, "a.rating>=?")
		args = append(args, *query.RatingMin)
	}
	if query.RatingMax != nil {
		if *query.RatingMax < 0 || *query.RatingMax > 5 {
			return nil, nil, newError(ErrInvalidPath, "评分必须在 0 到 5 之间", nil)
		}
		where = append(where, "a.rating<=?")
		args = append(args, *query.RatingMax)
	}
	appendInFilter(&where, &args, "a.color_label", normalizedFilterValues(query.ColorLabels, false))
	if query.Palette != nil {
		threshold, err := query.Palette.threshold()
		if err != nil {
			return nil, nil, newError(ErrInvalidPath, "画面颜色筛选无效", nil)
		}
		target, _ := paletteColor(query.Palette.Color)
		where = append(where, "palette_matches(a.dominant_colors, ?, ?, ?, ?) = 1")
		args = append(args, target.l, target.a, target.b, threshold)
	}
	appendInFilter(&where, &args, "LOWER(a.format)", normalizedFilterValues(query.Formats, true))
	appendInFilter(&where, &args, "LOWER(a.preview_status)", normalizedFilterValues(query.PreviewStatuses, true))
	if query.CapturedFromMS != nil {
		where = append(where, "a.captured_at>=?")
		args = append(args, *query.CapturedFromMS)
	}
	if query.CapturedToMS != nil {
		where = append(where, "a.captured_at<=?")
		args = append(args, *query.CapturedToMS)
	}
	if query.DiscoveredFromMS != nil {
		where = append(where, "a.discovered_at>=?")
		args = append(args, *query.DiscoveredFromMS)
	}
	if query.DiscoveredToMS != nil {
		where = append(where, "a.discovered_at<=?")
		args = append(args, *query.DiscoveredToMS)
	}
	appendInFilter(&where, &args, "LOWER(e.camera_make)", normalizedFilterValues(query.CameraMakes, true))
	appendInFilter(&where, &args, "LOWER(e.camera_model)", normalizedFilterValues(query.CameraModels, true))
	appendInFilter(&where, &args, "LOWER(e.lens_model)", normalizedFilterValues(query.LensModels, true))
	if query.ISOMin != nil {
		where = append(where, "e.iso>=?")
		args = append(args, *query.ISOMin)
	}
	if query.ISOMax != nil {
		where = append(where, "e.iso<=?")
		args = append(args, *query.ISOMax)
	}
	if query.ApertureMin != nil {
		where = append(where, "e.aperture>=?")
		args = append(args, *query.ApertureMin)
	}
	if query.ApertureMax != nil {
		where = append(where, "e.aperture<=?")
		args = append(args, *query.ApertureMax)
	}
	if query.FocalLengthMin != nil {
		where = append(where, "e.focal_length_mm>=?")
		args = append(args, *query.FocalLengthMin)
	}
	if query.FocalLengthMax != nil {
		where = append(where, "e.focal_length_mm<=?")
		args = append(args, *query.FocalLengthMax)
	}
	switch query.Orientation {
	case "landscape":
		where = append(where, "a.width>a.height")
	case "portrait":
		where = append(where, "a.height>a.width")
	case "square":
		where = append(where, "a.width=a.height AND a.width>0")
	case "":
	default:
		return nil, nil, newError(ErrInvalidPath, "不支持的方向筛选值", map[string]any{"orientation": query.Orientation})
	}
	if query.WidthMin != nil {
		where = append(where, "a.width>=?")
		args = append(args, *query.WidthMin)
	}
	if query.WidthMax != nil {
		where = append(where, "a.width<=?")
		args = append(args, *query.WidthMax)
	}
	if query.HeightMin != nil {
		where = append(where, "a.height>=?")
		args = append(args, *query.HeightMin)
	}
	if query.HeightMax != nil {
		where = append(where, "a.height<=?")
		args = append(args, *query.HeightMax)
	}
	// 画面比例筛选：把宽高折算成比值做带容差匹配（多选为「任一命中」）。
	// 取代旧的宽/高数值区间 UI；同一行里 width/height 都 >0 才参与比较，避免 0 宽高误命中。
	if len(query.AspectRatios) > 0 {
		ors := make([]string, 0, len(query.AspectRatios))
		for _, raw := range query.AspectRatios {
			w, h, ok := parseAspectRatio(raw)
			if !ok {
				return nil, nil, newError(ErrInvalidPath, "不支持的画面比例筛选值", map[string]any{"aspectRatio": raw})
			}
			ratio := float64(w) / float64(h)
			tolerance := ratio * 0.02
			ors = append(ors, "(a.height>0 AND a.width>0 AND CAST(a.width AS REAL)/a.height BETWEEN ? AND ?)")
			args = append(args, ratio-tolerance, ratio+tolerance)
		}
		where = append(where, "("+strings.Join(ors, " OR ")+")")
	}
	return where, args, nil
}

// parseAspectRatio 把 "16:9" 这类比例串解析成整数宽高。非法（缺冒号、非数字、非正）返回 ok=false。
func parseAspectRatio(raw string) (int, int, bool) {
	parts := strings.Split(strings.TrimSpace(raw), ":")
	if len(parts) != 2 {
		return 0, 0, false
	}
	w, errW := strconv.Atoi(strings.TrimSpace(parts[0]))
	h, errH := strconv.Atoi(strings.TrimSpace(parts[1]))
	if errW != nil || errH != nil || w <= 0 || h <= 0 {
		return 0, 0, false
	}
	return w, h, true
}

func buildAssetSearchQuery(value string) string {
	terms := strings.Fields(strings.TrimSpace(value))
	if len(terms) == 0 {
		return ""
	}
	for index, term := range terms {
		terms[index] = `"` + strings.ReplaceAll(term, `"`, `""`) + `"*`
	}
	return strings.Join(terms, " ")
}

func (s *store) listAssets(ctx context.Context, query AssetQuery, libraryID LibraryID, scan ScanStatus) (AssetPage, error) {
	limit := query.Limit
	if limit <= 0 {
		limit = 60
	}
	if limit > 200 {
		limit = 200
	}
	availability := query.Availability
	if availability == "" {
		availability = "active"
	}
	// 只读句柄（未升级的老库）不落 FTS：索引里已有的行照样能查，但排队中的脏行留在原处，
	// 等用户真正打开这个库时由可写句柄补齐。
	if buildAssetSearchQuery(query.Search) != "" && !s.readOnly {
		if err := s.flushAssetSearch(ctx); err != nil {
			return AssetPage{}, err
		}
	}
	excludedFolders, err := s.excludedFolderKeys(ctx)
	if err != nil {
		return AssetPage{}, err
	}
	where, args, err := buildAssetWhere(query, availability, excludedFolders)
	if err != nil {
		return AssetPage{}, err
	}
	// 默认排序 = 拍摄时间，也就是库的时间轴视图。没有 EXIF 拍摄时间的条目
	// （视频、截图、导出图）用文件修改时间补位，而不是让它们整批沉到列表末尾：
	// 那会让默认视图的底部堆起一大坨互不相干的新近文件，反而看不出时间顺序。
	// 注意 sortExpr 同时参与游标比较与 SELECT 列，必须是同一个表达式。
	sortExpr, direction, sortKey := "COALESCE(a.captured_at,a.modified_at_ns)", "DESC", "captured"
	switch query.Sort {
	case "name":
		sortExpr, direction, sortKey = "a.file_name COLLATE NOCASE", "ASC", "name"
	case "modified":
		sortExpr, direction, sortKey = "a.modified_at_ns", "DESC", "modified"
	case "size":
		sortExpr, direction, sortKey = "a.byte_size", "DESC", "size"
	case "rating":
		sortExpr, direction, sortKey = "a.rating", "DESC", "rating"
	case "discovered":
		sortExpr, direction, sortKey = "a.discovered_at", "DESC", "discovered"
	case "captured":
		sortExpr, direction, sortKey = "COALESCE(a.captured_at,a.modified_at_ns)", "DESC", "captured"
	}
	if strings.EqualFold(query.SortDirection, "asc") {
		direction = "ASC"
	} else if strings.EqualFold(query.SortDirection, "desc") {
		direction = "DESC"
	} else if query.SortDirection != "" {
		return AssetPage{}, newError(ErrInvalidPath, "不支持的排序方向", map[string]any{"direction": query.SortDirection})
	}
	if query.Cursor != "" {
		c, err := decodeCursor(query.Cursor)
		if err != nil {
			return AssetPage{}, newError(ErrInvalidPath, "分页游标无效", nil)
		}
		op := "<"
		if direction == "ASC" {
			op = ">"
		}
		where = append(where, fmt.Sprintf("(%s %s ? OR (%s = ? AND a.id %s ?))", sortExpr, op, sortExpr, op))
		var cursorArg any = c.Value
		if sortKey != "name" {
			numeric, parseErr := strconv.ParseInt(c.Value, 10, 64)
			if parseErr != nil {
				return AssetPage{}, parseErr
			}
			cursorArg = numeric
		}
		args = append(args, cursorArg, cursorArg, c.ID)
	}
	baseWhere := strings.Join(where, " AND ")
	var total int64
	countWhere, countArgs, err := buildAssetWhere(query, availability, excludedFolders)
	if err != nil {
		return AssetPage{}, err
	}
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM assets a LEFT JOIN folders f ON f.id=a.folder_id LEFT JOIN exif e ON e.asset_id=a.id WHERE `+strings.Join(countWhere, " AND "), countArgs...).Scan(&total); err != nil {
		return AssetPage{}, err
	}
	args = append(args, limit+1)
	sqlQuery := `SELECT a.id,a.relative_path,a.file_name,a.extension,a.format,a.mime_type,a.byte_size,a.modified_at_ns,a.duration_ms,a.width,a.height,a.orientation,a.is_animated,a.frame_count,COALESCE(lp.is_live_photo,0),COALESCE(lp.video_mime,''),COALESCE(lp.video_length,0),a.availability,COALESCE(t.id,''),COALESCE(t.entry_kind,''),a.preview_status,a.preview_error,a.metadata_status,a.display_title,a.notes,a.rating,a.color_label,a.is_favorite,a.captured_at,a.discovered_at,a.dominant_colors,a.cloud_photo_id,a.cloud_path,a.cloud_thumb_path,a.cloud_storage_source_id,a.cloud_storage_plugin_id,a.cloud_url_type,a.cloud_remote_updated_at,a.cloud_sync_state,a.cloud_sync_error,a.cloud_linked_at,
	e.camera_make,e.camera_model,e.lens_model,e.iso,e.aperture,e.shutter_seconds,e.focal_length_mm,e.latitude,e.longitude,(SELECT COUNT(*) FROM asset_clips ac WHERE ac.asset_id=a.id),` + sortExpr + `
	        FROM assets a LEFT JOIN folders f ON f.id=a.folder_id LEFT JOIN asset_live_photos lp ON lp.asset_id=a.id LEFT JOIN exif e ON e.asset_id=a.id LEFT JOIN trash_entries t ON t.id=a.trash_entry_id
        WHERE ` + baseWhere + ` ORDER BY ` + sortExpr + ` ` + direction + `,a.id ` + direction + ` LIMIT ?`
	rows, err := s.db.QueryContext(ctx, sqlQuery, args...)
	if err != nil {
		return AssetPage{}, err
	}
	defer rows.Close()
	items := make([]AssetDTO, 0, limit)
	var lastValue, lastID string
	hasMore := false
	for rows.Next() {
		if len(items) >= limit {
			hasMore = true
			break
		}
		var item AssetDTO
		var animated, favorite, livePhoto int
		var livePhotoVideoMIME sql.NullString
		var livePhotoVideoLength sql.NullInt64
		var captured sql.NullInt64
		var discovered int64
		var cameraMake, cameraModel, lensModel sql.NullString
		var iso sql.NullInt64
		var aperture, shutterSeconds, focalLengthMM, latitude, longitude sql.NullFloat64
		var sortValue any
		var dominantColors string
		var cloudPhotoID, cloudPath, cloudThumbPath, cloudSourceID, cloudPluginID, cloudURLType, cloudSyncState, cloudSyncError sql.NullString
		var cloudRemoteUpdatedAt sql.NullInt64
		var cloudLinkedAt sql.NullInt64
		if err := rows.Scan(&item.ID, &item.RelativePath, &item.FileName, &item.Extension, &item.Format, &item.MimeType, &item.ByteSize, &item.ModifiedAtNS, &item.DurationMS, &item.Width, &item.Height, &item.Orientation, &animated, &item.FrameCount, &livePhoto, &livePhotoVideoMIME, &livePhotoVideoLength, &item.Availability, &item.TrashEntryID, &item.TrashEntryKind, &item.PreviewStatus, &item.PreviewError, &item.MetadataStatus, &item.DisplayTitle, &item.Notes, &item.Rating, &item.ColorLabel, &favorite, &captured, &discovered, &dominantColors, &cloudPhotoID, &cloudPath, &cloudThumbPath, &cloudSourceID, &cloudPluginID, &cloudURLType, &cloudRemoteUpdatedAt, &cloudSyncState, &cloudSyncError, &cloudLinkedAt, &cameraMake, &cameraModel, &lensModel, &iso, &aperture, &shutterSeconds, &focalLengthMM, &latitude, &longitude, &item.ClipCount, &sortValue); err != nil {
			return AssetPage{}, err
		}
		item.IsAnimated = animated != 0
		item.FileType = strings.TrimPrefix(NormalizeExtension(item.Extension), ".")
		item.Category = CategoryOfExtension(item.Extension)
		item.IsFavorite = favorite != 0
		item.IsLivePhoto = livePhoto != 0
		item.LivePhotoVideoMIME = livePhotoVideoMIME.String
		item.LivePhotoVideoLength = livePhotoVideoLength.Int64
		item.CloudPhotoID = cloudPhotoID.String
		item.CloudPath = cloudPath.String
		item.CloudThumbPath = cloudThumbPath.String
		item.CloudStorageSourceID = cloudSourceID.String
		item.CloudStoragePluginID = cloudPluginID.String
		item.CloudURLType = cloudURLType.String
		item.CloudRemoteUpdatedAt = timeFromMillis(cloudRemoteUpdatedAt)
		item.CloudLinkedAt = timeFromMillis(cloudLinkedAt)
		item.CloudSyncState = cloudSyncState.String
		item.CloudSyncError = cloudSyncError.String
		item.UploadStatus = assetUploadStatus(item.CloudPhotoID)
		item.IsUploaded = item.UploadStatus == AssetUploadStatusUploaded
		item.CapturedAt = timeFromMillis(captured)
		_ = json.Unmarshal([]byte(dominantColors), &item.DominantColors)
		if cameraMake.Valid || cameraModel.Valid || lensModel.Valid || iso.Valid || aperture.Valid || shutterSeconds.Valid || focalLengthMM.Valid || latitude.Valid || longitude.Valid {
			item.EXIF = &ExifMetadataDTO{
				CameraMake: cameraMake.String, CameraModel: cameraModel.String, LensModel: lensModel.String,
				ISO: nullableInt(iso), Aperture: nullableFloat(aperture), ShutterSeconds: nullableFloat(shutterSeconds),
				FocalLengthMM: nullableFloat(focalLengthMM), Latitude: nullableFloat(latitude), Longitude: nullableFloat(longitude),
			}
		}
		item.DiscoveredAt = time.UnixMilli(discovered).UTC()
		thumbnailKey := derivativeCacheKey(item.ID, item.ModifiedAtNS, item.ByteSize, derivativeThumbnail)
		previewKey := derivativeCacheKey(item.ID, item.ModifiedAtNS, item.ByteSize, derivativePreview)
		item.ThumbnailURL = "/__local-library/thumbnail/" + string(item.ID) + "?library=" + string(libraryID) + "&v=" + thumbnailKey
		item.PreviewURL = "/__local-library/preview/" + string(item.ID) + "?library=" + string(libraryID) + "&v=" + previewKey
		// The original endpoint ignores "v", but the WebView reuses the decoded
		// bitmap it holds for an identical URL even though the response is
		// no-store. Busting on the file's mtime is what makes an overwritten
		// original (image edit, external change) show its new pixels when the
		// preview or the editor is (re)opened from row data instead of from an
		// ImageEditResult that already carries a fresh key.
		item.OriginalURL = "/__local-library/original/" + string(item.ID) + "?library=" + string(libraryID) + "&v=" + strconv.FormatInt(item.ModifiedAtNS, 10)
		if item.IsLivePhoto {
			item.LivePhotoVideoURL = "/__local-library/livephoto/" + string(item.ID) + "?library=" + string(libraryID) + "&v=" + thumbnailKey
		}
		items = append(items, item)
		lastID = string(item.ID)
		switch value := sortValue.(type) {
		case int64:
			lastValue = strconv.FormatInt(value, 10)
		case float64:
			lastValue = strconv.FormatInt(int64(value), 10)
		case string:
			lastValue = value
		case []byte:
			lastValue = string(value)
		default:
			lastValue = fmt.Sprint(value)
		}
	}
	// Close the result rows before the follow-up organization query. Holding
	// the rows open keeps a pool connection checked out; if several listAssets
	// calls run at once the pool is exhausted and loadAssetOrganization's own
	// query would wait forever (connection-pool deadlock).
	if err := rows.Close(); err != nil {
		return AssetPage{}, err
	}
	if err := s.loadAssetOrganization(ctx, items); err != nil {
		return AssetPage{}, err
	}
	if err := s.loadAssetDerivations(ctx, libraryID, items); err != nil {
		return AssetPage{}, err
	}
	next := ""
	if hasMore {
		next = encodeCursor(lastValue, lastID)
	}
	return AssetPage{Items: items, NextCursor: next, Total: total, IsComplete: scan.State == "completed", Scan: scan}, rows.Err()
}

func (s *store) assetIDsForQuery(ctx context.Context, query AssetQuery) ([]AssetID, int64, error) {
	availability := query.Availability
	if availability == "" {
		availability = "active"
	}
	if buildAssetSearchQuery(query.Search) != "" {
		if err := s.flushAssetSearch(ctx); err != nil {
			return nil, 0, err
		}
	}
	excludedFolders, err := s.excludedFolderKeys(ctx)
	if err != nil {
		return nil, 0, err
	}
	where, args, err := buildAssetWhere(query, availability, excludedFolders)
	if err != nil {
		return nil, 0, err
	}
	whereSQL := strings.Join(where, " AND ")
	var total int64
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM assets a LEFT JOIN folders f ON f.id=a.folder_id LEFT JOIN exif e ON e.asset_id=a.id WHERE `+whereSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT a.id FROM assets a LEFT JOIN folders f ON f.id=a.folder_id LEFT JOIN exif e ON e.asset_id=a.id WHERE `+whereSQL+` ORDER BY a.id`, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	ids := make([]AssetID, 0, total)
	for rows.Next() {
		var id AssetID
		if err := rows.Scan(&id); err != nil {
			return nil, 0, err
		}
		ids = append(ids, id)
	}
	return ids, total, rows.Err()
}

func (s *store) listFolders(ctx context.Context) ([]FolderDTO, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT f.id,f.parent_id,f.relative_path,f.name,COUNT(a.id),COALESCE(f.excluded,0) FROM folders f LEFT JOIN assets a ON a.folder_id=f.id AND a.availability='active' WHERE f.availability='active' GROUP BY f.id ORDER BY f.relative_path COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []FolderDTO{}
	for rows.Next() {
		var item FolderDTO
		var parent sql.NullString
		if err := rows.Scan(&item.ID, &parent, &item.RelativePath, &item.Name, &item.AssetCount, &item.Excluded); err != nil {
			return nil, err
		}
		if parent.Valid {
			item.ParentID = &parent.String
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

// excludedFolderKeys 返回被标记「排除」且仍可用的文件夹 path_key，交给 buildAssetWhere 拼成
// NOT 谓词。查询本身只读一次，listAssets 的 count 与主查询共用同一份结果。
func (s *store) excludedFolderKeys(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT path_key FROM folders WHERE availability='active' AND excluded=1`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	keys := []string{}
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}

// setFolderExcluded 打开 / 关闭某个文件夹的「排除」标记。排除只作用于查询：该文件夹及其
// 整棵子树都不会出现在任何资产查询结果里，磁盘内容、索引与计数都不动。
func (s *store) setFolderExcluded(ctx context.Context, relative string, excluded bool) (FolderDTO, error) {
	_, key, err := normalizeRelative(relative)
	if err != nil {
		return FolderDTO{}, err
	}
	if key == "" {
		return FolderDTO{}, newError(ErrInvalidPath, "不能排除资源库根目录", nil)
	}
	value := 0
	if excluded {
		value = 1
	}
	result, err := s.db.ExecContext(ctx, `UPDATE folders SET excluded=?,updated_at=? WHERE path_key=? AND availability='active'`, value, unixMillis(time.Now()), key)
	if err != nil {
		return FolderDTO{}, err
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return FolderDTO{}, err
	}
	if rows == 0 {
		return FolderDTO{}, newError(ErrInvalidPath, "文件夹不存在", map[string]any{"path": relative})
	}
	return s.folderByPathKey(ctx, key)
}

func nullableInt(value sql.NullInt64) *int {
	if !value.Valid {
		return nil
	}
	result := int(value.Int64)
	return &result
}

func nullableFloat(value sql.NullFloat64) *float64 {
	if !value.Valid {
		return nil
	}
	result := value.Float64
	return &result
}

func (s *store) validateAssetMove(ctx context.Context, id AssetID, sourceKey, destinationKey string) error {
	var currentKey, availability string
	if err := s.db.QueryRowContext(ctx, `SELECT path_key,availability FROM assets WHERE id=?`, id).Scan(&currentKey, &availability); err != nil {
		if err == sql.ErrNoRows {
			return newError(ErrAssetNotFound, "未找到资产", map[string]any{"assetId": id})
		}
		return err
	}
	if availability != "active" || currentKey != sourceKey {
		return newError(ErrInvalidPath, "资产不可用或源路径已变更", map[string]any{"assetId": id})
	}
	var conflictingID string
	err := s.db.QueryRowContext(ctx, `SELECT id FROM assets WHERE path_key=?`, destinationKey).Scan(&conflictingID)
	if err == nil && conflictingID != string(id) {
		return newError(ErrPathConflict, "目标路径已存在另一项资产，不会覆盖", map[string]any{"assetId": conflictingID})
	}
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	return nil
}

func (s *store) finishMoveActiveAsset(ctx context.Context, id AssetID, oldRelative, newRelative string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	oldNormalized, oldKey, err := normalizeRelative(oldRelative)
	if err != nil || oldNormalized == "" {
		if err != nil {
			return err
		}
		return newError(ErrInvalidPath, "源路径无效", nil)
	}
	newNormalized, newKey, err := normalizeRelative(newRelative)
	if err != nil || newNormalized == "" {
		if err != nil {
			return err
		}
		return newError(ErrInvalidPath, "目标路径无效", nil)
	}
	var currentID string
	if err := tx.QueryRowContext(ctx, `SELECT id FROM assets WHERE id=? AND path_key=? AND availability='active'`, id, oldKey).Scan(&currentID); err != nil {
		if err == sql.ErrNoRows {
			return newError(ErrInvalidPath, "资产源路径已变更或不可用", map[string]any{"assetId": id, "path": oldNormalized})
		}
		return err
	}
	var conflictingID string
	err = tx.QueryRowContext(ctx, `SELECT id FROM assets WHERE path_key=?`, newKey).Scan(&conflictingID)
	if err == nil && conflictingID != string(id) {
		return newError(ErrPathConflict, "目标路径已存在另一项资产，不会覆盖", map[string]any{"assetId": conflictingID, "path": newNormalized})
	}
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	folderRelative := filepath.ToSlash(filepath.Dir(string(newNormalized)))
	if folderRelative == "." {
		folderRelative = ""
	}
	var folderID any
	if folderRelative != "" {
		_, folderKey, err := normalizeRelative(folderRelative)
		if err != nil {
			return err
		}
		var targetFolderID string
		if err := tx.QueryRowContext(ctx, `SELECT id FROM folders WHERE path_key=? AND availability='active'`, folderKey).Scan(&targetFolderID); err != nil {
			if err == sql.ErrNoRows {
				return newError(ErrInvalidPath, "目标文件夹不存在或不可用", map[string]any{"path": folderRelative})
			}
			return err
		}
		folderID = targetFolderID
	}
	fileName := filepath.Base(filepath.FromSlash(string(newNormalized)))
	extension := strings.ToLower(filepath.Ext(fileName))
	if _, err := tx.ExecContext(ctx, `UPDATE assets SET folder_id=?,relative_path=?,path_key=?,file_name=?,extension=?,technical_updated_at=? WHERE id=?`,
		folderID, string(newNormalized), newKey, fileName, extension, time.Now().UnixMilli(), id); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *store) assetPath(ctx context.Context, id AssetID) (relative, mime, status string, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT relative_path,mime_type,availability FROM assets WHERE id=?`, id).Scan(&relative, &mime, &status)
	if err == sql.ErrNoRows {
		err = newError(ErrAssetNotFound, "资产不存在", map[string]any{"assetId": id})
	}
	return
}

// assetCategory derives an asset's category from its stored extension. The
// category is no longer persisted: it is a pure function of the file type plus
// the installed plugin set, so it can never go stale in the database.
func (s *store) assetCategory(ctx context.Context, id AssetID) (string, error) {
	var extension string
	err := s.db.QueryRowContext(ctx, `SELECT extension FROM assets WHERE id=?`, id).Scan(&extension)
	if err == sql.ErrNoRows {
		err = newError(ErrAssetNotFound, "资产不存在", map[string]any{"assetId": id})
	}
	return CategoryOfExtension(extension), err
}

func (s *store) livePhotoMime(ctx context.Context, id AssetID) (string, error) {
	var mime string
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(lp.video_mime,'') FROM assets a LEFT JOIN asset_live_photos lp ON lp.asset_id=a.id WHERE a.id=?`, id).Scan(&mime)
	if err == sql.ErrNoRows {
		err = newError(ErrAssetNotFound, "资产不存在", map[string]any{"assetId": id})
	}
	return mime, err
}

// updateLivePhoto persists the Live Photo descriptor for an asset that was
// indexed before the feature existed. Called from the scan backfill path in
// reconcileKnownFile when an unchanged file turns out to carry an embedded
// motion-video segment. A sentinel length of -1 is written when the file is
// NOT a Live Photo so the backfill never re-probes it on subsequent scans.
func (s *store) updateLivePhoto(ctx context.Context, id AssetID, desc livePhotoDescriptor) error {
	if desc.VideoOffset <= 0 && !desc.Probed {
		return nil
	}
	isLive := 0
	mime := ""
	length := int64(-1) // sentinel: probed, not a live photo
	if desc.VideoOffset > 0 {
		isLive = 1
		mime = desc.VideoMIME
		length = desc.VideoLength
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var currentLength sql.NullInt64
	if err := tx.QueryRowContext(ctx, `SELECT video_length FROM asset_live_photos WHERE asset_id=?`, id).Scan(&currentLength); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if currentLength.Valid && currentLength.Int64 != 0 {
		return tx.Commit()
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO asset_live_photos(asset_id,is_live_photo,video_mime,video_length)
		VALUES(?,?,?,?) ON CONFLICT(asset_id) DO UPDATE SET
		is_live_photo=excluded.is_live_photo,video_mime=excluded.video_mime,video_length=excluded.video_length`, id, isLive, mime, length); err != nil {
		return err
	}
	return tx.Commit()
}

type derivativeRecord struct {
	AssetID      AssetID
	Variant      derivativeVariant
	CacheKey     string
	MaxDimension int
	Width        int
	Height       int
	ByteSize     int64
	Status       string
	Error        string
	LastAccessed int64
}

func (s *store) derivativeSource(ctx context.Context, id AssetID) (source derivativeSource, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT relative_path,mime_type,availability,modified_at_ns,byte_size,orientation,format,extension,duration_ms FROM assets WHERE id=?`, id).
		Scan(&source.RelativePath, &source.MimeType, &source.Availability, &source.ModifiedAtNS, &source.ByteSize, &source.Orientation, &source.Format, &source.Extension, &source.DurationMS)
	if err == sql.ErrNoRows {
		err = newError(ErrAssetNotFound, "asset does not exist", map[string]any{"assetId": id})
	}
	source.Category = CategoryOfExtension(source.Extension)
	return
}

func (s *store) derivativeRecord(ctx context.Context, id AssetID, variant derivativeVariant) (record derivativeRecord, err error) {
	return s.derivatives.record(ctx, id, variant)
}

func (s *store) setDerivativeResult(ctx context.Context, id AssetID, variant derivativeVariant, cacheKey string, maxDimension, width, height int, byteSize int64, status, derivativeError string) error {
	return s.derivatives.setResult(ctx, id, variant, cacheKey, maxDimension, width, height, byteSize, status, derivativeError)
}

func (s *store) touchDerivative(ctx context.Context, id AssetID, variant derivativeVariant) error {
	return s.derivatives.touch(ctx, id, variant)
}

func (s *store) previewDerivativeEntries(ctx context.Context) ([]derivativeRecord, error) {
	return s.derivatives.previewEntries(ctx)
}

func (s *store) deleteDerivative(ctx context.Context, id AssetID, variant derivativeVariant, cacheKey string) error {
	return s.derivatives.delete(ctx, id, variant, cacheKey)
}

func (s *store) setPreviewResult(ctx context.Context, id AssetID, status, previewError string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE assets SET preview_status=?,preview_error=?,technical_updated_at=? WHERE id=?`, status, boundedError(previewError), time.Now().UnixMilli(), id)
	return err
}

// setDominantColors replaces an asset's stored palette without touching its
// preview state. Used by the explicit "re-analyse colours" action, which
// re-extracts from the existing thumbnail rather than regenerating a preview.
// The version column is stamped so a later scan does not treat the fresh
// palette as stale.
func (s *store) setDominantColors(ctx context.Context, id AssetID, colors []string) error {
	result, err := s.db.ExecContext(ctx, `UPDATE assets SET dominant_colors=?,dominant_colors_version=?,technical_updated_at=? WHERE id=?`, encodeDominantColors(colors), dominantColorVersion, time.Now().UnixMilli(), id)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return newError(ErrAssetNotFound, "资产不存在", map[string]any{"id": id})
	}
	return nil
}

// assetColorAnalysisSource returns the fields needed to re-extract a palette:
// the source file path and the file's category, so non-image assets are refused.
func (s *store) assetColorAnalysisSource(ctx context.Context, id AssetID) (relativePath, category, availability string, err error) {
	var extension string
	err = s.db.QueryRowContext(ctx, `SELECT relative_path,extension,availability FROM assets WHERE id=?`, id).
		Scan(&relativePath, &extension, &availability)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", newError(ErrAssetNotFound, "资产不存在", map[string]any{"id": id})
	}
	return relativePath, CategoryOfExtension(extension), availability, err
}

// resetThumbnails invalidates every grid-thumbnail derivative and resets the
// preview state of all image assets so their thumbnails regenerate on the next
// render pass. It returns the number of affected assets.
func (s *store) resetThumbnails(ctx context.Context) (int64, error) {
	if err := s.derivatives.deleteVariant(ctx, derivativeThumbnail); err != nil {
		return 0, err
	}
	result, err := s.db.ExecContext(ctx, `UPDATE assets SET preview_status='pending', preview_error='', dominant_colors='[]', technical_updated_at=? WHERE `+imageExtensionPredicate("extension"), time.Now().UnixMilli())
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// requeuePreviewsForExtensions flips the preview state of active assets whose
// extension is in exts to 'pending', so the next scan re-inspects them. Used
// when a newly enabled preview plugin makes formats the library previously
// treated as plain files readable as images.
func (s *store) requeuePreviewsForExtensions(ctx context.Context, exts []string) (int64, error) {
	if len(exts) == 0 {
		return 0, nil
	}
	expr, args := extensionInSQL("extension", exts)
	queryArgs := append([]any{time.Now().UnixMilli()}, args...)
	result, err := s.db.ExecContext(ctx, `UPDATE assets SET preview_status='pending', preview_error='', metadata_status='partial', technical_updated_at=? WHERE availability='active' AND `+expr, queryArgs...)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// demotePreviewsForExtensions marks active assets whose extension is in exts as
// plain files (no preview) and returns their IDs so the caller can drop the
// cached derivative files. Used when a preview plugin is disabled: the format
// stops being an image, so any thumbnail/preview generated by that plugin must
// stop being served instead of lingering in the cache.
func (s *store) demotePreviewsForExtensions(ctx context.Context, exts []string) ([]AssetID, error) {
	if len(exts) == 0 {
		return nil, nil
	}
	expr, args := extensionInSQL("extension", exts)
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM assets WHERE availability='active' AND `+expr, args...)
	if err != nil {
		return nil, err
	}
	ids := make([]AssetID, 0, 16)
	for rows.Next() {
		var id AssetID
		if scanErr := rows.Scan(&id); scanErr != nil {
			rows.Close()
			return nil, scanErr
		}
		ids = append(ids, id)
	}
	if closeErr := rows.Close(); closeErr != nil {
		return nil, closeErr
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	queryArgs := append([]any{time.Now().UnixMilli()}, args...)
	if _, err := s.db.ExecContext(ctx, `UPDATE assets SET preview_status='unavailable', preview_error='', metadata_status='unavailable', technical_updated_at=? WHERE availability='active' AND `+expr, queryArgs...); err != nil {
		return nil, err
	}
	return ids, nil
}

func (s *store) setAssetCloudLink(ctx context.Context, id AssetID, photoID string) error {
	photoID = strings.TrimSpace(photoID)
	if photoID == "" {
		return newError(ErrInvalidPath, "云端照片 ID 不能为空", nil)
	}
	linkedAt := time.Now().UnixMilli()
	// COALESCE keeps the first link time: re-linking an asset to an already
	// existing cloud copy must not rewrite when it was originally uploaded.
	result, err := s.db.ExecContext(ctx, `UPDATE assets SET cloud_photo_id=?,cloud_storage_source_id=NULL,cloud_storage_plugin_id=NULL,cloud_path=NULL,cloud_thumb_path=NULL,cloud_url_type=NULL,cloud_remote_updated_at=NULL,cloud_sync_state=?,cloud_sync_error='',cloud_linked_at=COALESCE(cloud_linked_at,?) WHERE id=?`, photoID, CloudSyncStatePending, linkedAt, id)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return newError(ErrAssetNotFound, "资产不存在", map[string]any{"id": id})
	}
	return nil
}

func (s *store) clearAssetCloudLink(ctx context.Context, id AssetID) error {
	result, err := s.db.ExecContext(ctx, `UPDATE assets SET cloud_photo_id=NULL,cloud_storage_source_id=NULL,cloud_storage_plugin_id=NULL,cloud_path=NULL,cloud_thumb_path=NULL,cloud_url_type=NULL,cloud_remote_updated_at=NULL,cloud_sync_state=NULL,cloud_sync_error=NULL,cloud_linked_at=NULL WHERE id=?`, id)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return newError(ErrAssetNotFound, "资产不存在", map[string]any{"id": id})
	}
	return nil
}

func nullableStringValue(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func (s *store) applyCloudPhotoChanges(ctx context.Context, changes []CloudPhotoChange, cursor string, completed bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, change := range changes {
		if strings.TrimSpace(change.ID) == "" || change.UpdatedAt.IsZero() {
			return errors.New("invalid cloud photo change")
		}
		remoteUpdatedAt := change.UpdatedAt.UTC().UnixMilli()
		if change.DeletedAt != nil {
			if _, err := tx.ExecContext(ctx, `UPDATE assets SET cloud_sync_state=?,cloud_sync_error='',cloud_remote_updated_at=?
				WHERE cloud_photo_id=? AND (cloud_remote_updated_at IS NULL OR cloud_remote_updated_at<?)`,
				CloudSyncStateDeletedRemote, remoteUpdatedAt, change.ID, remoteUpdatedAt); err != nil {
				return err
			}
			continue
		}
		if _, err := tx.ExecContext(ctx, `UPDATE assets SET cloud_path=?,cloud_thumb_path=?,cloud_storage_source_id=?,cloud_storage_plugin_id=?,cloud_url_type=?,cloud_remote_updated_at=?,cloud_sync_state=?,cloud_sync_error=''
			WHERE cloud_photo_id=? AND (cloud_remote_updated_at IS NULL OR cloud_remote_updated_at<?)`,
			nullableStringValue(change.Path), nullableStringValue(change.ThumbPath), nullableStringValue(change.StorageSourceID), nullableStringValue(change.StoragePluginID), change.StorageURLType,
			remoteUpdatedAt, CloudSyncStateSynced, change.ID, remoteUpdatedAt); err != nil {
			return err
		}
	}
	if cursor != "" {
		if _, err := tx.ExecContext(ctx, `INSERT INTO library_meta(key,value) VALUES('cloud_sync_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, cursor); err != nil {
			return err
		}
	}
	if completed {
		if _, err := tx.ExecContext(ctx, `INSERT INTO library_meta(key,value) VALUES('cloud_sync_last_success_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// cloudObjectRegistration is the local projection of one object the cloud has
// registered for a storage source. Storage maintenance compares these keys
// against what the plugin source actually holds: a registered key with no
// object on the source is "missing", an object with no registered key is an
// orphan.
type cloudObjectRegistration struct {
	AssetID    AssetID
	PhotoID    string
	Title      string
	Path       string
	ThumbPath  string
	HasThumb   bool
	UploadedAt *time.Time
}

// cloudObjectRegistrations lists every active, cloud-linked asset for one
// storage source. ThumbPath is reported separately so maintenance can tell a
// missing original from a missing thumbnail, and HasThumb records whether the
// cloud ever received a thumbnail key for the object.
func (s *store) cloudObjectRegistrations(ctx context.Context, sourceID string) ([]cloudObjectRegistration, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, COALESCE(cloud_photo_id,''), COALESCE(display_title,''),
		       COALESCE(cloud_path,''), COALESCE(cloud_thumb_path,''), cloud_linked_at
		FROM assets
		WHERE availability='active' AND cloud_storage_source_id=?
		  AND cloud_photo_id IS NOT NULL AND cloud_photo_id!=''`, sourceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]cloudObjectRegistration, 0)
	for rows.Next() {
		var item cloudObjectRegistration
		var linkedAt sql.NullInt64
		if err := rows.Scan(&item.AssetID, &item.PhotoID, &item.Title, &item.Path, &item.ThumbPath, &linkedAt); err != nil {
			return nil, err
		}
		if item.Path == "" {
			continue
		}
		item.HasThumb = item.ThumbPath != ""
		item.UploadedAt = timeFromMillis(linkedAt)
		items = append(items, item)
	}
	return items, rows.Err()
}

// cloudObjectOwnerByKey indexes registrations by object key so a source listing
// can resolve "does this object have an owner?" in O(1). Only originals are
// indexed: a thumbnail key is never treated as an owner of its own object.
func cloudObjectOwnerByKey(items []cloudObjectRegistration) map[string]cloudObjectRegistration {
	owners := make(map[string]cloudObjectRegistration, len(items))
	for _, item := range items {
		if item.Path == "" {
			continue
		}
		if _, exists := owners[item.Path]; !exists {
			owners[item.Path] = item
		}
	}
	return owners
}

func (s *store) cloudSyncStatus(ctx context.Context) (CloudSyncStatus, error) {
	status := CloudSyncStatus{}
	rows, err := s.db.QueryContext(ctx, `SELECT key,value FROM library_meta WHERE key IN ('cloud_sync_cursor','cloud_sync_last_success_at')`)
	if err != nil {
		return status, err
	}
	defer rows.Close()
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return status, err
		}
		switch key {
		case "cloud_sync_cursor":
			status.Cursor = value
		case "cloud_sync_last_success_at":
			parsed, parseErr := time.Parse(time.RFC3339Nano, value)
			if parseErr == nil {
				status.LastSuccessAt = &parsed
			}
		}
	}
	return status, rows.Err()
}

func (s *store) assetCloudLink(ctx context.Context, id AssetID) (photoID string, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT COALESCE(cloud_photo_id,'') FROM assets WHERE id=?`, id).Scan(&photoID)
	if errors.Is(err, sql.ErrNoRows) {
		err = newError(ErrAssetNotFound, "资产不存在", map[string]any{"id": id})
	}
	return
}

func (s *store) updateAssetMetadata(ctx context.Context, id AssetID, title, notes string, rating int, color string, favorite bool) error {
	if rating < 0 || rating > 5 {
		return newError(ErrInvalidPath, "评分必须在 0 到 5 之间", nil)
	}
	result, err := s.db.ExecContext(ctx, `UPDATE assets SET display_title=?,notes=?,rating=?,color_label=?,is_favorite=? WHERE id=?`, title, notes, rating, color, favorite, id)
	if err != nil {
		return err
	}
	count, _ := result.RowsAffected()
	if count == 0 {
		return newError(ErrAssetNotFound, "资产不存在", nil)
	}
	return nil
}

func (s *store) trashAsset(ctx context.Context, id AssetID, trashID, payloadRelative string, size int64) (string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var original string
	if err := tx.QueryRowContext(ctx, `SELECT relative_path FROM assets WHERE id=? AND availability<>'trashed'`, id).Scan(&original); err != nil {
		if err == sql.ErrNoRows {
			return "", newError(ErrAssetNotFound, "资产不存在或已在回收站中", nil)
		}
		return "", err
	}
	now := time.Now().UnixMilli()
	if _, err := tx.ExecContext(ctx, `INSERT INTO trash_entries(id,asset_id,original_path,payload_relative_path,state,total_bytes,trashed_at) VALUES(?,?,?,?,?,?,?)`, trashID, id, original, payloadRelative, "trashed", size, now); err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE assets SET availability='trashed',trash_entry_id=? WHERE id=?`, trashID, id); err != nil {
		return "", err
	}
	return original, tx.Commit()
}

func (s *store) restoreAsset(ctx context.Context, id AssetID) (trashID, original, payload string, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT t.id,t.original_path,t.payload_relative_path FROM trash_entries t JOIN assets a ON a.id=t.asset_id WHERE a.id=? AND t.state='trashed'`, id).Scan(&trashID, &original, &payload)
	if err == sql.ErrNoRows {
		err = newError(ErrAssetNotFound, "回收站中没有该资产", nil)
	}
	return
}

func (s *store) permanentDeleteInfo(ctx context.Context, id AssetID) (availability, relative, trashID, payload string, err error) {
	var nullableTrashID, nullablePayload sql.NullString
	err = s.db.QueryRowContext(ctx, `
		SELECT a.availability,a.relative_path,t.id,t.payload_relative_path
		FROM assets a LEFT JOIN trash_entries t ON t.id=a.trash_entry_id
		WHERE a.id=?`, id).Scan(&availability, &relative, &nullableTrashID, &nullablePayload)
	if err == sql.ErrNoRows {
		err = newError(ErrAssetNotFound, "资产不存在", map[string]any{"assetId": id})
		return
	}
	if nullableTrashID.Valid {
		trashID = nullableTrashID.String
	}
	if nullablePayload.Valid {
		payload = nullablePayload.String
	}
	return
}

func (s *store) removeMissingAsset(ctx context.Context, id AssetID) error {
	result, err := s.db.ExecContext(ctx, `DELETE FROM assets WHERE id=? AND availability='missing'`, id)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return newError(ErrAssetNotFound, "失联资产不存在或状态已变更", map[string]any{"assetId": id})
	}
	return nil
}

func (s *store) finishPermanentDelete(ctx context.Context, id AssetID) error {
	result, err := s.db.ExecContext(ctx, `DELETE FROM assets WHERE id=?`, id)
	if err != nil {
		return err
	}
	count, _ := result.RowsAffected()
	if count == 0 {
		return newError(ErrAssetNotFound, "资产不存在", map[string]any{"assetId": id})
	}
	return nil
}

func (s *store) finishRestore(ctx context.Context, id AssetID, trashID string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `UPDATE assets SET availability='active',trash_entry_id=NULL WHERE id=?`, id); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM trash_entries WHERE id=?`, trashID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *store) folderByPathKey(ctx context.Context, pathKey string) (FolderDTO, error) {
	var item FolderDTO
	var parent sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT f.id,f.parent_id,f.relative_path,f.name,
		(SELECT COUNT(*) FROM assets a WHERE a.folder_id=f.id AND a.availability='active'),
		COALESCE(f.excluded,0)
		FROM folders f WHERE f.path_key=? AND f.availability='active'`, pathKey).
		Scan(&item.ID, &parent, &item.RelativePath, &item.Name, &item.AssetCount, &item.Excluded)
	if parent.Valid {
		item.ParentID = &parent.String
	}
	return item, err
}

func (s *store) folderUsage(ctx context.Context, folderID string) (childFolders, assets int64, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT
		(SELECT COUNT(*) FROM folders WHERE parent_id=?),
		(SELECT COUNT(*) FROM assets WHERE folder_id=?)`, folderID, folderID).Scan(&childFolders, &assets)
	return
}

func (s *store) deleteEmptyFolder(ctx context.Context, pathKey string) error {
	result, err := s.db.ExecContext(ctx, `DELETE FROM folders
		WHERE path_key=?
		AND NOT EXISTS (SELECT 1 FROM folders child WHERE child.parent_id=folders.id)
		AND NOT EXISTS (SELECT 1 FROM assets asset WHERE asset.folder_id=folders.id)`, pathKey)
	if err != nil {
		return err
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if rows == 0 {
		return newError(ErrPathConflict, "文件夹不为空或索引不存在", nil)
	}
	return nil
}

type folderTrashRecord struct {
	ID                    string
	FolderID              string
	OriginalPath          string
	PayloadRelativePath   string
	TotalBytes            int64
	ManagedAssetCount     int64
	OtherFileCount        int64
	DirectoryCount        int64
	TrashedAtMilliseconds int64
}

func escapeLike(value string) string {
	return strings.NewReplacer("\\", "\\\\", "%", "\\%", "_", "\\_").Replace(value)
}

func (s *store) activeAssetPathsBelow(ctx context.Context, folderKey string) (map[string]struct{}, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT a.relative_path FROM assets a
		JOIN folders f ON f.id=a.folder_id
		WHERE a.availability='active' AND (f.path_key=? OR f.path_key LIKE ? ESCAPE '\')`,
		folderKey, escapeLike(folderKey)+"/%")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string]struct{})
	for rows.Next() {
		var relative string
		if err := rows.Scan(&relative); err != nil {
			return nil, err
		}
		_, key, err := normalizeRelative(relative)
		if err != nil {
			return nil, err
		}
		result[key] = struct{}{}
	}
	return result, rows.Err()
}

func (s *store) trashFolder(ctx context.Context, folderID, folderKey, trashID, originalPath, payloadRelative string, preview FolderDeletionPreview) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var currentID string
	if err := tx.QueryRowContext(ctx, `SELECT id FROM folders WHERE id=? AND path_key=? AND availability='active'`, folderID, folderKey).Scan(&currentID); err != nil {
		if err == sql.ErrNoRows {
			return newError(ErrInvalidPath, "文件夹索引不存在或状态已变更", nil)
		}
		return err
	}
	now := time.Now().UnixMilli()
	if _, err := tx.ExecContext(ctx, `INSERT INTO trash_entries(
		id,asset_id,folder_id,entry_kind,original_path,payload_relative_path,state,total_bytes,
		managed_asset_count,other_file_count,directory_count,trashed_at
	) VALUES(?,NULL,?,'folder',?,?, 'trashed',?,?,?,?,?)`,
		trashID, folderID, originalPath, payloadRelative, preview.TotalBytes,
		preview.ManagedAssetCount, preview.OtherFileCount, preview.DirectoryCount, now); err != nil {
		return err
	}
	like := escapeLike(folderKey) + "/%"
	if _, err := tx.ExecContext(ctx, `UPDATE assets SET availability='trashed',trash_entry_id=?
		WHERE folder_id IN (SELECT id FROM folders WHERE path_key=? OR path_key LIKE ? ESCAPE '\')
		AND availability='active'`, trashID, folderKey, like); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE folders SET availability='trashed',updated_at=?
		WHERE path_key=? OR path_key LIKE ? ESCAPE '\'`, now, folderKey, like); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *store) folderTrashRecord(ctx context.Context, trashID string) (folderTrashRecord, error) {
	var record folderTrashRecord
	var folderID sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT id,folder_id,original_path,payload_relative_path,total_bytes,
		managed_asset_count,other_file_count,directory_count,trashed_at
		FROM trash_entries WHERE id=? AND entry_kind='folder' AND state='trashed'`, trashID).
		Scan(&record.ID, &folderID, &record.OriginalPath, &record.PayloadRelativePath, &record.TotalBytes,
			&record.ManagedAssetCount, &record.OtherFileCount, &record.DirectoryCount, &record.TrashedAtMilliseconds)
	if err == sql.ErrNoRows {
		return folderTrashRecord{}, newError(ErrInvalidPath, "回收站中没有该文件夹", map[string]any{"trashId": trashID})
	}
	if err != nil {
		return folderTrashRecord{}, err
	}
	if !folderID.Valid || folderID.String == "" {
		return folderTrashRecord{}, newError(ErrInvalidLibrary, "文件夹回收站记录已损坏", map[string]any{"trashId": trashID})
	}
	record.FolderID = folderID.String
	return record, nil
}

func (s *store) listFolderTrash(ctx context.Context) ([]FolderTrashEntry, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id,original_path,total_bytes,managed_asset_count,other_file_count,directory_count,trashed_at
		FROM trash_entries WHERE entry_kind='folder' AND state='trashed' ORDER BY trashed_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []FolderTrashEntry{}
	for rows.Next() {
		var item FolderTrashEntry
		var trashedAt int64
		if err := rows.Scan(&item.ID, &item.OriginalPath, &item.TotalBytes, &item.ManagedAssetCount, &item.OtherFileCount, &item.DirectoryCount, &trashedAt); err != nil {
			return nil, err
		}
		item.Name = filepath.Base(filepath.FromSlash(item.OriginalPath))
		item.TrashedAt = time.UnixMilli(trashedAt).UTC()
		result = append(result, item)
	}
	return result, rows.Err()
}

func (s *store) finishRestoreFolder(ctx context.Context, record folderTrashRecord, newRoot string, parentID *string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	oldRoot, oldRootKey, err := normalizeRelative(record.OriginalPath)
	if err != nil {
		return err
	}
	newRootNormalized, newRootKey, err := normalizeRelative(newRoot)
	if err != nil {
		return err
	}
	oldLike := escapeLike(oldRootKey) + "/%"

	folderRows, err := tx.QueryContext(ctx, `SELECT id,relative_path FROM folders WHERE path_key=? OR path_key LIKE ? ESCAPE '\' ORDER BY length(path_key)`, oldRootKey, oldLike)
	if err != nil {
		return err
	}
	type folderPathUpdate struct{ id, relative, key, name string }
	folderUpdates := []folderPathUpdate{}
	for folderRows.Next() {
		var id, relative string
		if err := folderRows.Scan(&id, &relative); err != nil {
			folderRows.Close()
			return err
		}
		suffix := strings.TrimPrefix(relative, string(oldRoot))
		rewritten, key, err := normalizeRelative(string(newRootNormalized) + suffix)
		if err != nil {
			folderRows.Close()
			return err
		}
		folderUpdates = append(folderUpdates, folderPathUpdate{id: id, relative: string(rewritten), key: key, name: filepath.Base(filepath.FromSlash(string(rewritten)))})
	}
	if err := folderRows.Close(); err != nil {
		return err
	}
	if len(folderUpdates) == 0 || folderUpdates[0].id != record.FolderID {
		return newError(ErrInvalidLibrary, "folder trash record no longer matches its folder", map[string]any{"trashId": record.ID})
	}

	assetRows, err := tx.QueryContext(ctx, `SELECT id,relative_path FROM assets WHERE trash_entry_id=? AND availability='trashed'`, record.ID)
	if err != nil {
		return err
	}
	type assetPathUpdate struct{ id, relative, key, fileName string }
	assetUpdates := []assetPathUpdate{}
	for assetRows.Next() {
		var id, relative string
		if err := assetRows.Scan(&id, &relative); err != nil {
			assetRows.Close()
			return err
		}
		suffix := strings.TrimPrefix(relative, string(oldRoot))
		rewritten, key, err := normalizeRelative(string(newRootNormalized) + suffix)
		if err != nil {
			assetRows.Close()
			return err
		}
		assetUpdates = append(assetUpdates, assetPathUpdate{id: id, relative: string(rewritten), key: key, fileName: filepath.Base(filepath.FromSlash(string(rewritten)))})
	}
	if err := assetRows.Close(); err != nil {
		return err
	}

	// Move path keys out of the unique-key namespace before assigning their final values.
	for _, update := range folderUpdates {
		if _, err := tx.ExecContext(ctx, `UPDATE folders SET path_key=? WHERE id=?`, "restore:"+record.ID+":"+update.id, update.id); err != nil {
			return err
		}
	}
	for _, update := range assetUpdates {
		if _, err := tx.ExecContext(ctx, `UPDATE assets SET path_key=? WHERE id=?`, "restore:"+record.ID+":"+update.id, update.id); err != nil {
			return err
		}
	}
	for index, update := range folderUpdates {
		updatedParentID := parentID
		if index > 0 {
			parentRelative := filepath.ToSlash(filepath.Dir(update.relative))
			if parentRelative == "." {
				parentRelative = ""
			}
			_, parentKey, err := normalizeRelative(parentRelative)
			if err != nil {
				return err
			}
			for _, candidate := range folderUpdates {
				if candidate.key == parentKey {
					id := candidate.id
					updatedParentID = &id
					break
				}
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE folders SET parent_id=?,relative_path=?,path_key=?,name=?,availability='active',updated_at=? WHERE id=?`,
			updatedParentID, update.relative, update.key, update.name, time.Now().UnixMilli(), update.id); err != nil {
			return err
		}
	}
	for _, update := range assetUpdates {
		folderRelative := filepath.ToSlash(filepath.Dir(update.relative))
		if folderRelative == "." {
			folderRelative = ""
		}
		var folderID any
		if folderRelative != "" {
			_, folderKey, err := normalizeRelative(folderRelative)
			if err != nil {
				return err
			}
			var resolvedFolderID string
			if err := tx.QueryRowContext(ctx, `SELECT id FROM folders WHERE path_key=?`, folderKey).Scan(&resolvedFolderID); err != nil {
				return err
			}
			folderID = resolvedFolderID
		}
		if _, err := tx.ExecContext(ctx, `UPDATE assets SET folder_id=?,relative_path=?,path_key=?,file_name=?,availability='active',trash_entry_id=NULL WHERE id=?`,
			folderID, update.relative, update.key, update.fileName, update.id); err != nil {
			return err
		}
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM trash_entries WHERE id=? AND entry_kind='folder'`, record.ID)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected != 1 {
		return newError(ErrInvalidLibrary, "folder trash record disappeared during restore", nil)
	}
	_ = newRootKey
	return tx.Commit()
}

func (s *store) assetIDsForTrashEntry(ctx context.Context, trashID string) ([]AssetID, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM assets WHERE trash_entry_id=?`, trashID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]AssetID, 0)
	for rows.Next() {
		var id AssetID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *store) finishMoveActiveFolder(ctx context.Context, folderID, oldRoot, newRoot string, parentID *string) (FolderDTO, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return FolderDTO{}, err
	}
	defer tx.Rollback()

	oldRootNormalized, oldRootKey, err := normalizeRelative(oldRoot)
	if err != nil || oldRootNormalized == "" {
		if err != nil {
			return FolderDTO{}, err
		}
		return FolderDTO{}, newError(ErrInvalidPath, "\u4e0d\u80fd\u79fb\u52a8\u8d44\u6e90\u5e93\u6839\u76ee\u5f55", nil)
	}
	newRootNormalized, newRootKey, err := normalizeRelative(newRoot)
	if err != nil || newRootNormalized == "" {
		if err != nil {
			return FolderDTO{}, err
		}
		return FolderDTO{}, newError(ErrInvalidPath, "\u76ee\u6807\u6587\u4ef6\u5939\u8def\u5f84\u65e0\u6548", nil)
	}
	if err := tx.QueryRowContext(ctx, `SELECT id FROM folders WHERE id=? AND path_key=? AND availability='active'`, folderID, oldRootKey).Scan(new(string)); err != nil {
		if err == sql.ErrNoRows {
			return FolderDTO{}, newError(ErrInvalidPath, "\u6587\u4ef6\u5939\u7d22\u5f15\u4e0d\u5b58\u5728\u6216\u72b6\u6001\u5df2\u53d8\u66f4", map[string]any{"path": oldRootNormalized})
		}
		return FolderDTO{}, err
	}
	var conflictingID string
	err = tx.QueryRowContext(ctx, `SELECT id FROM folders WHERE path_key=?`, newRootKey).Scan(&conflictingID)
	if err == nil && conflictingID != folderID {
		return FolderDTO{}, newError(ErrPathConflict, "\u76ee\u6807\u4f4d\u7f6e\u5df2\u5b58\u5728\u540c\u540d\u6587\u4ef6\u5939\uff0c\u8d44\u6e90\u5e93\u4e0d\u4f1a\u8986\u76d6", map[string]any{"path": newRootNormalized})
	}
	if err != nil && err != sql.ErrNoRows {
		return FolderDTO{}, err
	}

	oldLike := escapeLike(oldRootKey) + "/%"
	folderRows, err := tx.QueryContext(ctx, `SELECT id,relative_path FROM folders
		WHERE availability='active' AND (path_key=? OR path_key LIKE ? ESCAPE '\') ORDER BY length(path_key)`, oldRootKey, oldLike)
	if err != nil {
		return FolderDTO{}, err
	}
	type folderPathUpdate struct{ id, relative, key, name string }
	folderUpdates := []folderPathUpdate{}
	for folderRows.Next() {
		var id, relative string
		if err := folderRows.Scan(&id, &relative); err != nil {
			_ = folderRows.Close()
			return FolderDTO{}, err
		}
		suffix := strings.TrimPrefix(relative, string(oldRootNormalized))
		rewritten, key, err := normalizeRelative(string(newRootNormalized) + suffix)
		if err != nil {
			_ = folderRows.Close()
			return FolderDTO{}, err
		}
		folderUpdates = append(folderUpdates, folderPathUpdate{id: id, relative: string(rewritten), key: key, name: filepath.Base(filepath.FromSlash(string(rewritten)))})
	}
	if err := folderRows.Close(); err != nil {
		return FolderDTO{}, err
	}
	if len(folderUpdates) == 0 || folderUpdates[0].id != folderID {
		return FolderDTO{}, newError(ErrInvalidLibrary, "\u6587\u4ef6\u5939\u5b50\u6811\u7d22\u5f15\u5df2\u635f\u574f", map[string]any{"path": oldRootNormalized})
	}

	assetRows, err := tx.QueryContext(ctx, `SELECT id,relative_path FROM assets WHERE availability<>'trashed' AND folder_id IN (
		SELECT id FROM folders WHERE availability='active' AND (path_key=? OR path_key LIKE ? ESCAPE '\')
	)`, oldRootKey, oldLike)
	if err != nil {
		return FolderDTO{}, err
	}
	type assetPathUpdate struct{ id, relative, key, fileName string }
	assetUpdates := []assetPathUpdate{}
	for assetRows.Next() {
		var id, relative string
		if err := assetRows.Scan(&id, &relative); err != nil {
			_ = assetRows.Close()
			return FolderDTO{}, err
		}
		suffix := strings.TrimPrefix(relative, string(oldRootNormalized))
		rewritten, key, err := normalizeRelative(string(newRootNormalized) + suffix)
		if err != nil {
			_ = assetRows.Close()
			return FolderDTO{}, err
		}
		assetUpdates = append(assetUpdates, assetPathUpdate{id: id, relative: string(rewritten), key: key, fileName: filepath.Base(filepath.FromSlash(string(rewritten)))})
	}
	if err := assetRows.Close(); err != nil {
		return FolderDTO{}, err
	}

	for _, update := range folderUpdates {
		if _, err := tx.ExecContext(ctx, `UPDATE folders SET path_key=? WHERE id=?`, "move:"+folderID+":"+update.id, update.id); err != nil {
			return FolderDTO{}, err
		}
	}
	for _, update := range assetUpdates {
		if _, err := tx.ExecContext(ctx, `UPDATE assets SET path_key=? WHERE id=?`, "move:"+folderID+":"+update.id, update.id); err != nil {
			return FolderDTO{}, err
		}
	}
	folderIDsByKey := make(map[string]string, len(folderUpdates))
	for _, update := range folderUpdates {
		folderIDsByKey[update.key] = update.id
	}
	now := time.Now().UnixMilli()
	for index, update := range folderUpdates {
		updatedParentID := parentID
		if index > 0 {
			parentRelative := filepath.ToSlash(filepath.Dir(update.relative))
			if parentRelative == "." {
				parentRelative = ""
			}
			_, parentKey, err := normalizeRelative(parentRelative)
			if err != nil {
				return FolderDTO{}, err
			}
			parent, found := folderIDsByKey[parentKey]
			if !found {
				return FolderDTO{}, newError(ErrInvalidLibrary, "\u6587\u4ef6\u5939\u5b50\u6811\u7f3a\u5c11\u7236\u7ea7\u7d22\u5f15", map[string]any{"path": update.relative})
			}
			updatedParentID = &parent
		}
		if _, err := tx.ExecContext(ctx, `UPDATE folders SET parent_id=?,relative_path=?,path_key=?,name=?,updated_at=? WHERE id=?`,
			updatedParentID, update.relative, update.key, update.name, now, update.id); err != nil {
			return FolderDTO{}, err
		}
	}
	for _, update := range assetUpdates {
		folderRelative := filepath.ToSlash(filepath.Dir(update.relative))
		if folderRelative == "." {
			folderRelative = ""
		}
		var assetFolderID any
		if folderRelative != "" {
			_, folderKey, err := normalizeRelative(folderRelative)
			if err != nil {
				return FolderDTO{}, err
			}
			if id, found := folderIDsByKey[folderKey]; found {
				assetFolderID = id
			} else if err := tx.QueryRowContext(ctx, `SELECT id FROM folders WHERE path_key=? AND availability='active'`, folderKey).Scan(&assetFolderID); err != nil {
				return FolderDTO{}, err
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE assets SET folder_id=?,relative_path=?,path_key=?,file_name=? WHERE id=?`,
			assetFolderID, update.relative, update.key, update.fileName, update.id); err != nil {
			return FolderDTO{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return FolderDTO{}, err
	}
	return s.folderByPathKey(ctx, newRootKey)
}

func (s *store) finishPermanentDeleteFolder(ctx context.Context, record folderTrashRecord) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM assets WHERE trash_entry_id=? AND availability='trashed'`, record.ID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM folders WHERE id=? AND availability='trashed'`, record.FolderID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM trash_entries WHERE id=? AND entry_kind='folder'`, record.ID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *store) trashEntryKindForAsset(ctx context.Context, id AssetID) (trashID, kind string, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT t.id,t.entry_kind FROM assets a JOIN trash_entries t ON t.id=a.trash_entry_id
		WHERE a.id=? AND a.availability='trashed' AND t.state='trashed'`, id).Scan(&trashID, &kind)
	if err == sql.ErrNoRows {
		err = newError(ErrAssetNotFound, "回收站中没有该资产", map[string]any{"assetId": id})
	}
	return
}

func (s *store) trashEntryKind(ctx context.Context, trashID string) (string, error) {
	var kind string
	err := s.db.QueryRowContext(ctx, `SELECT entry_kind FROM trash_entries WHERE id=? AND state='trashed'`, trashID).Scan(&kind)
	if err == sql.ErrNoRows {
		return "", newError(ErrAssetNotFound, "回收站条目不存在", map[string]any{"trashId": trashID})
	}
	return kind, err
}
