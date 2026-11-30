package local_library

import (
	"context"
	"time"
)

// faceModelRecord mirrors one row of face_models: the audit record of an
// installed model slot (yunet / sface). id is the primary key, so upgrading a
// model rewrites its row and every vector stored under the previous
// (id, version) pair stops matching the library's current key — that rewrite is
// the whole "model changed → re-analyse" mechanism. License and source are kept
// next to the hash so compliance can be audited from the database alone.
type faceModelRecord struct {
	ID          string
	Version     string
	Kind        string
	File        string
	License     string
	LicenseURL  string
	Source      string
	SHA256      string
	SizeBytes   int64
	InstalledAt int64
}

// faceModelRecordFor builds the row for one verified model.
func faceModelRecordFor(model FaceInferenceModel, now time.Time) faceModelRecord {
	return faceModelRecord{
		ID:          model.ID,
		Version:     model.Version,
		Kind:        model.Kind,
		File:        model.File,
		License:     model.License,
		LicenseURL:  model.LicenseURL,
		Source:      model.Source,
		SHA256:      model.SHA256,
		SizeBytes:   model.SizeBytes,
		InstalledAt: unixMillis(now),
	}
}

func (s *store) upsertFaceModel(ctx context.Context, record faceModelRecord) error {
	return upsertFaceModelWith(ctx, s.db, record)
}

func upsertFaceModelWith(ctx context.Context, executor assetDerivationExecer, record faceModelRecord) error {
	_, err := executor.ExecContext(ctx, `INSERT INTO face_models(id,version,kind,file,license,license_url,source,sha256,size_bytes,installed_at)
		 VALUES(?,?,?,?,?,?,?,?,?,?)
		 ON CONFLICT(id) DO UPDATE SET
		     version=excluded.version, kind=excluded.kind, file=excluded.file,
		     license=excluded.license, license_url=excluded.license_url, source=excluded.source,
		     sha256=excluded.sha256, size_bytes=excluded.size_bytes, installed_at=excluded.installed_at`,
		record.ID, record.Version, record.Kind, record.File, record.License, record.LicenseURL,
		record.Source, record.SHA256, record.SizeBytes, record.InstalledAt)
	return err
}

// listFaceModels returns the installed models, ordered by id so callers can
// compare two snapshots cheaply.
func (s *store) listFaceModels(ctx context.Context) ([]faceModelRecord, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id,version,kind,file,license,license_url,source,sha256,size_bytes,installed_at
		 FROM face_models ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	records := []faceModelRecord{}
	for rows.Next() {
		var record faceModelRecord
		if err := rows.Scan(&record.ID, &record.Version, &record.Kind, &record.File, &record.License,
			&record.LicenseURL, &record.Source, &record.SHA256, &record.SizeBytes, &record.InstalledAt); err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	return records, rows.Err()
}
