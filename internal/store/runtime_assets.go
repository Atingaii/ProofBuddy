package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/tencent/codex-bridge/internal/protocol"
)

type RuntimeAssetState struct {
	protocol.RuntimeAssetsSyncPayload
	AppliedRevision int64  `json:"appliedRevision"`
	Status          string `json:"status"`
	Error           string `json:"error,omitempty"`
	UpdatedAt       int64  `json:"updatedAt,omitempty"`
}

const runtimeAssetsColumns = `revision, digest, assets_json, applied_revision, status, error, updated_at`

func (s *Store) migrateRuntimeAssets(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS runtime_asset_assignments (
		agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
		user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		revision INTEGER NOT NULL, digest TEXT NOT NULL, assets_json TEXT NOT NULL,
		applied_revision INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
	)`)
	return err
}

func defaultRuntimeAssets() RuntimeAssetState {
	return RuntimeAssetState{Status: "unconfigured", RuntimeAssetsSyncPayload: protocol.RuntimeAssetsSyncPayload{
		Assets: protocol.RuntimeAssets{MCPServers: []protocol.RuntimeMCPServer{}, Skills: []protocol.RuntimeSkill{}},
	}}
}

func scanRuntimeAssetState(row *sql.Row) (RuntimeAssetState, error) {
	state := defaultRuntimeAssets()
	var assets string
	err := row.Scan(&state.Revision, &state.Digest, &assets, &state.AppliedRevision, &state.Status, &state.Error, &state.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return state, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(assets), &state.Assets)
	}
	return state, err
}

func (s *Store) RuntimeAssetsForAgent(ctx context.Context, uid, agentID string) (RuntimeAssetState, error) {
	return scanRuntimeAssetState(s.db.QueryRowContext(ctx, `SELECT `+runtimeAssetsColumns+` FROM runtime_asset_assignments WHERE agent_id = ? AND user_id = ?`, agentID, uid))
}

func (s *Store) SaveRuntimeAssets(ctx context.Context, uid, agentID string, expected int64, assets protocol.RuntimeAssets) (RuntimeAssetState, error) {
	if err := assets.Validate(); err != nil {
		return RuntimeAssetState{}, err
	}
	if assets.MCPServers == nil {
		assets.MCPServers = []protocol.RuntimeMCPServer{}
	}
	if assets.Skills == nil {
		assets.Skills = []protocol.RuntimeSkill{}
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return RuntimeAssetState{}, err
	}
	defer tx.Rollback()
	var owned bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM agents WHERE id = ? AND user_id = ? AND deleted_at IS NULL)`, agentID, uid).Scan(&owned); err != nil {
		return RuntimeAssetState{}, err
	}
	if !owned {
		return RuntimeAssetState{}, ErrNotFound
	}
	previous, err := scanRuntimeAssetState(tx.QueryRowContext(ctx, `SELECT `+runtimeAssetsColumns+` FROM runtime_asset_assignments WHERE agent_id = ? AND user_id = ?`, agentID, uid))
	if err != nil {
		return RuntimeAssetState{}, err
	}
	if previous.Revision != expected {
		return RuntimeAssetState{}, ErrConflict
	}
	digest := assets.Digest()
	if previous.Digest == digest {
		return previous, tx.Commit()
	}
	out := RuntimeAssetState{AppliedRevision: previous.AppliedRevision, Status: "pending", UpdatedAt: time.Now().Unix(),
		RuntimeAssetsSyncPayload: protocol.RuntimeAssetsSyncPayload{Revision: expected + 1, Digest: digest, Assets: assets}}
	encoded, err := json.Marshal(assets)
	if err != nil {
		return RuntimeAssetState{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO runtime_asset_assignments (agent_id, user_id, revision, digest, assets_json, applied_revision, status, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(agent_id) DO UPDATE SET
		revision=excluded.revision, digest=excluded.digest, assets_json=excluded.assets_json, status='pending', error='', updated_at=excluded.updated_at`,
		agentID, uid, out.Revision, digest, string(encoded), out.AppliedRevision, out.Status, out.UpdatedAt); err != nil {
		return RuntimeAssetState{}, err
	}
	return out, tx.Commit()
}

func (s *Store) RecordRuntimeAssetsAck(ctx context.Context, agentID string, ack protocol.RuntimeAssetsAckPayload) error {
	if ack.Error != "" {
		_, err := s.db.ExecContext(ctx, `UPDATE runtime_asset_assignments SET status = 'error', error = ?, updated_at = ?
			WHERE agent_id = ? AND revision = ? AND digest = ? AND applied_revision < revision`, ack.Error, time.Now().Unix(), agentID, ack.Revision, ack.Digest)
		return err
	}
	_, err := s.db.ExecContext(ctx, `UPDATE runtime_asset_assignments SET applied_revision = revision, status = 'applied', error = '', updated_at = ?
		WHERE agent_id = ? AND revision = ? AND digest = ? AND (applied_revision < revision OR status != 'applied')`, time.Now().Unix(), agentID, ack.Revision, ack.Digest)
	return err
}
