package store

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUpgradeAgentsReadsFirstReleaseSchemaWithoutMigrating(t *testing.T) {
	ctx := context.Background()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "legacy.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()

	legacySchema, err := os.ReadFile("migrations/001_sqlite.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repository.pool.Exec(ctx, string(legacySchema)); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	for _, node := range []struct {
		id      string
		version string
		revoked *time.Time
	}{
		{id: "active", version: "1.1.0"},
		{id: "pending", version: ""},
		{id: "revoked", version: "1.1.0", revoked: &now},
		{id: "revoked-key", version: "1.1.0"},
	} {
		if _, err := repository.pool.Exec(ctx, `
INSERT INTO nodes(id,agent_version,last_seen_at,revoked_at)
VALUES ($1,$2,$3,$4)`, node.id, node.version, now, node.revoked); err != nil {
			t.Fatal(err)
		}
	}
	for index, key := range []struct {
		nodeID  string
		revoked *time.Time
	}{
		{nodeID: "active"},
		{nodeID: "revoked"},
		{nodeID: "revoked-key", revoked: &now},
	} {
		if _, err := repository.pool.Exec(ctx, `
INSERT INTO node_keys(fingerprint,node_id,public_key,revoked_at)
VALUES ($1,$2,$3,$4)`, key.nodeID+"-key", key.nodeID, bytes.Repeat([]byte{byte(index + 1)}, 32), key.revoked); err != nil {
			t.Fatal(err)
		}
	}

	agents, err := repository.UpgradeAgents(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(agents) != 1 || agents[0].NodeID != "active" || agents[0].AgentVersion != "1.1.0" ||
		agents[0].LastSeenAt == nil || !agents[0].LastSeenAt.Equal(now) {
		t.Fatalf("upgrade agents = %#v", agents)
	}
	var migrationTables int
	if err := repository.pool.QueryRow(ctx, `
SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='l4way_schema_migrations'`).Scan(&migrationTables); err != nil {
		t.Fatal(err)
	}
	if migrationTables != 0 {
		t.Fatal("upgrade preflight unexpectedly migrated the legacy database")
	}
}
