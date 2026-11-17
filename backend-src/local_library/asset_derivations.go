package local_library

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// assetDerivationKindRepaint is the only kind written today. The column exists
// so crop, upscale and friends can reuse the table without a migration.
const assetDerivationKindRepaint = "repaint"

// assetDerivationRepaintTagName is attached to every repaint result so the
// generated images are findable as a group — the filename marker alone is only
// visible in the grid, not in the tag list. It reads as a tag, not as metadata,
// because that is what it is: the user can remove it, rename it or filter by it
// like any other tag.
const assetDerivationRepaintTagName = "AI改图"

// assetDerivationEdge is one recorded "asset was produced from source" row,
// without either asset's summary columns.
type assetDerivationEdge struct {
	ID            string
	AssetID       AssetID
	SourceAssetID AssetID
	Kind          string
	Provider      string
	Model         string
	Prompt        string
	ImageSize     string
	CreatedAt     int64
}

// derivationOfSourceRow joins an edge with the produced asset, which is what a
// source photo's history list renders.
type derivationOfSourceRow struct {
	assetDerivationEdge
	DerivedPath       string
	DerivedFileName   string
	DerivedModifiedNS int64
	DerivedByteSize   int64
}

// derivationOfAssetRow joins an edge with the source asset, which is what
// answers "where did this picture come from".
type derivationOfAssetRow struct {
	assetDerivationEdge
	SourcePath       string
	SourceFileName   string
	SourceModifiedNS int64
	SourceByteSize   int64
}

func (s *store) insertAssetDerivation(ctx context.Context, edge assetDerivationEdge) error {
	return insertAssetDerivationTx(ctx, s.db, edge)
}

// assetDerivationExecer is the subset shared by *sql.DB and *sql.Tx, so the edge
// insert reads the same inside and outside the tagging transaction.
type assetDerivationExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func insertAssetDerivationTx(ctx context.Context, db assetDerivationExecer, edge assetDerivationEdge) error {
	_, err := db.ExecContext(ctx,
		`INSERT INTO asset_derivations(id,asset_id,source_asset_id,kind,provider,model,prompt,image_size,created_at)
		 VALUES(?,?,?,?,?,?,?,?,?)`,
		edge.ID, edge.AssetID, edge.SourceAssetID, edge.Kind, edge.Provider, edge.Model, edge.Prompt, edge.ImageSize, edge.CreatedAt)
	return err
}

// insertAssetDerivationWithTag records the edge and puts tagName on the produced
// asset in one transaction, creating the tag when the library does not have it
// yet. Both halves land together or not at all: the write, the re-index and the
// derivation row have already happened by the time this runs, so a failure here
// must not leave a registered result that the user cannot find by tag.
//
// The tag is looked up by name_key (the same normalization createTag uses), so
// the auto tag attaches to a tag the user already has under the same name
// instead of failing on the UNIQUE constraint or creating a near-duplicate.
func (s *store) insertAssetDerivationWithTag(ctx context.Context, edge assetDerivationEdge, tagName string) error {
	name, key, err := normalizeOrganizationName(tagName, "标签")
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := insertAssetDerivationTx(ctx, tx, edge); err != nil {
		return err
	}
	tagID, err := ensureTagByName(ctx, tx, name, key)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO asset_tags(asset_id,tag_id) VALUES(?,?)`, edge.AssetID, tagID); err != nil {
		return err
	}
	return tx.Commit()
}

// ensureTagByName returns the id of the tag with that name_key, creating it when
// it is missing. The insert is OR IGNORE and the lookup is repeated afterwards
// so a tag created concurrently (the user typing the same name in the tag
// editor) resolves to that row instead of failing the whole registration.
func ensureTagByName(ctx context.Context, tx *sql.Tx, name, key string) (string, error) {
	var tagID string
	err := tx.QueryRowContext(ctx, `SELECT id FROM tags WHERE name_key=?`, key).Scan(&tagID)
	if err == nil {
		return tagID, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO tags(id,name,name_key,color,created_at) VALUES(?,?,?,'',?)`,
		newID(), name, key, time.Now().UnixMilli()); err != nil {
		return "", err
	}
	if err := tx.QueryRowContext(ctx, `SELECT id FROM tags WHERE name_key=?`, key).Scan(&tagID); err != nil {
		return "", err
	}
	return tagID, nil
}

// deleteAssetDerivation removes one edge by its own id. Deleting an asset never
// needs to call this: the two foreign keys cascade, which is what keeps the
// semantics — derived asset gone means edge gone, source gone means edge gone
// but the derived asset stays — in one place.
func (s *store) deleteAssetDerivation(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM asset_derivations WHERE id=?`, id)
	return err
}

// derivationsBySource returns, per source asset, the assets generated from it,
// newest first, each joined with the produced asset's scan identity so a
// thumbnail URL can be built without more queries.
func (s *store) derivationsBySource(ctx context.Context, sourceIDs []AssetID) (map[AssetID][]derivationOfSourceRow, error) {
	result := make(map[AssetID][]derivationOfSourceRow)
	if len(sourceIDs) == 0 {
		return result, nil
	}
	for chunk := range chunkedAssetIDs(sourceIDs, sqliteBatchParameters) {
		args := make([]any, 0, len(chunk))
		for _, id := range chunk {
			args = append(args, id)
		}
		rows, err := s.db.QueryContext(ctx, `SELECT d.id,d.asset_id,d.source_asset_id,d.kind,d.provider,d.model,d.prompt,d.image_size,d.created_at,
			a.relative_path,a.file_name,a.modified_at_ns,a.byte_size
			FROM asset_derivations d JOIN assets a ON a.id=d.asset_id
			WHERE d.source_asset_id IN (`+queryPlaceholders(len(chunk))+`)
			ORDER BY d.created_at DESC, d.id DESC`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var row derivationOfSourceRow
			if err := rows.Scan(&row.ID, &row.AssetID, &row.SourceAssetID, &row.Kind, &row.Provider, &row.Model,
				&row.Prompt, &row.ImageSize, &row.CreatedAt, &row.DerivedPath, &row.DerivedFileName,
				&row.DerivedModifiedNS, &row.DerivedByteSize); err != nil {
				rows.Close()
				return nil, err
			}
			result[row.SourceAssetID] = append(result[row.SourceAssetID], row)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return result, nil
}

// derivationsByAsset returns, per derived asset, the edge it came from, joined
// with the source asset's scan identity. A generated asset has at most one
// origin, which the table enforces with UNIQUE(asset_id).
func (s *store) derivationsByAsset(ctx context.Context, assetIDs []AssetID) (map[AssetID]derivationOfAssetRow, error) {
	result := make(map[AssetID]derivationOfAssetRow)
	if len(assetIDs) == 0 {
		return result, nil
	}
	for chunk := range chunkedAssetIDs(assetIDs, sqliteBatchParameters) {
		args := make([]any, 0, len(chunk))
		for _, id := range chunk {
			args = append(args, id)
		}
		rows, err := s.db.QueryContext(ctx, `SELECT d.id,d.asset_id,d.source_asset_id,d.kind,d.provider,d.model,d.prompt,d.image_size,d.created_at,
			s.relative_path,s.file_name,s.modified_at_ns,s.byte_size
			FROM asset_derivations d JOIN assets s ON s.id=d.source_asset_id
			WHERE d.asset_id IN (`+queryPlaceholders(len(chunk))+`)`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var row derivationOfAssetRow
			if err := rows.Scan(&row.ID, &row.AssetID, &row.SourceAssetID, &row.Kind, &row.Provider, &row.Model,
				&row.Prompt, &row.ImageSize, &row.CreatedAt, &row.SourcePath, &row.SourceFileName,
				&row.SourceModifiedNS, &row.SourceByteSize); err != nil {
				rows.Close()
				return nil, err
			}
			result[row.AssetID] = row
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return result, nil
}

// derivationThumbnailURL mirrors the URL the asset list builds, so a history
// entry's preview busts its cache exactly like any other thumbnail.
func derivationThumbnailURL(libraryID LibraryID, id AssetID, modifiedNS, byteSize int64) string {
	return "/__local-library/thumbnail/" + string(id) + "?library=" + string(libraryID) +
		"&v=" + derivativeCacheKey(id, modifiedNS, byteSize, derivativeThumbnail)
}

func (row derivationOfSourceRow) dto(libraryID LibraryID) AssetDerivationDTO {
	return AssetDerivationDTO{
		ID: row.ID, AssetID: row.AssetID, SourceAssetID: row.SourceAssetID, Kind: row.Kind,
		Provider: row.Provider, Model: row.Model, Prompt: row.Prompt, ImageSize: row.ImageSize,
		CreatedAt: time.UnixMilli(row.CreatedAt).UTC(),
		FileName:  row.DerivedFileName, RelativePath: row.DerivedPath,
		ThumbnailURL: derivationThumbnailURL(libraryID, row.AssetID, row.DerivedModifiedNS, row.DerivedByteSize),
		ModifiedNS:   row.DerivedModifiedNS, ByteSize: row.DerivedByteSize,
	}
}

func (row derivationOfAssetRow) sourceDTO(libraryID LibraryID) AssetDerivationSourceDTO {
	return AssetDerivationSourceDTO{
		AssetID: row.SourceAssetID, Kind: row.Kind,
		Provider: row.Provider, Model: row.Model, Prompt: row.Prompt, ImageSize: row.ImageSize,
		CreatedAt: time.UnixMilli(row.CreatedAt).UTC(),
		FileName:  row.SourceFileName, RelativePath: row.SourcePath,
		ThumbnailURL: derivationThumbnailURL(libraryID, row.SourceAssetID, row.SourceModifiedNS, row.SourceByteSize),
		ModifiedNS:   row.SourceModifiedNS, ByteSize: row.SourceByteSize,
	}
}

// loadAssetDerivations fills both derivation directions on a page of assets in
// two batched queries, the way loadAssetOrganization fills tags and
// collections, so a page does not cost a query per row.
func (s *store) loadAssetDerivations(ctx context.Context, libraryID LibraryID, items []AssetDTO) error {
	if len(items) == 0 {
		return nil
	}
	ids := make([]AssetID, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	edges, err := s.derivationsBySource(ctx, ids)
	if err != nil {
		return err
	}
	origins, err := s.derivationsByAsset(ctx, ids)
	if err != nil {
		return err
	}
	for index := range items {
		if rows := edges[items[index].ID]; len(rows) > 0 {
			derivations := make([]AssetDerivationDTO, 0, len(rows))
			for _, row := range rows {
				derivations = append(derivations, row.dto(libraryID))
			}
			items[index].Derivations = derivations
		}
		if row, ok := origins[items[index].ID]; ok {
			source := row.sourceDTO(libraryID)
			items[index].DerivedFrom = &source
		}
	}
	return nil
}

// ListAssetDerivations returns both directions of one asset's derivation graph:
// where it came from, and what was generated from it.
func (m *Manager) ListAssetDerivations(id AssetID) (AssetDerivationsDTO, error) {
	if !isOpaqueID(string(id)) {
		return AssetDerivationsDTO{}, newError(ErrAssetNotFound, "资产标识无效", nil)
	}
	session, err := m.requireAvailableSession()
	if err != nil {
		return AssetDerivationsDTO{}, err
	}
	// Confirm the asset exists (and is not a dangling id) before answering with
	// an empty graph, so the caller can tell "no derivations" from "no asset".
	if _, _, _, err := session.store.assetPath(session.ctx, id); err != nil {
		return AssetDerivationsDTO{}, err
	}
	libraryID := session.manifest.LibraryID
	result := AssetDerivationsDTO{AssetID: id, Items: []AssetDerivationDTO{}}

	edges, err := session.store.derivationsBySource(session.ctx, []AssetID{id})
	if err != nil {
		return AssetDerivationsDTO{}, err
	}
	for _, row := range edges[id] {
		result.Items = append(result.Items, row.dto(libraryID))
	}
	origins, err := session.store.derivationsByAsset(session.ctx, []AssetID{id})
	if err != nil {
		return AssetDerivationsDTO{}, err
	}
	if row, ok := origins[id]; ok {
		source := row.sourceDTO(libraryID)
		result.Source = &source
	}
	return result, nil
}
