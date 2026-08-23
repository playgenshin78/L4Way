package store

import (
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	controlv1 "l4way.local/l4way/gen/control/v1"
	"l4way.local/l4way/internal/cluster"
	shared "l4way.local/l4way/internal/control"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/securechannel"
	"l4way.local/l4way/internal/spec"
	"l4way.local/l4way/internal/usage"
)

func TestSQLiteQueryRewritePreservesNumberedParameterReuse(t *testing.T) {
	query := `UPDATE sample SET first=$2,second=$2 WHERE id=$1 AND version=$3`
	want := `UPDATE sample SET first=?2,second=?2 WHERE id=?1 AND version=?3`
	if actual := rewriteQuery(query); actual != want {
		t.Fatalf("rewritten query = %q, want %q", actual, want)
	}
}

func TestMigrateRemovesPreReleaseUnlinedForwards(t *testing.T) {
	ctx := context.Background()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "line-only.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	clean := cluster.Plan{
		SchemaVersion: cluster.PlanSchemaVersionV1, ID: "default", Revision: 1, NodeOfflineAfterSeconds: 90,
	}
	if _, err := repository.ApplyClusterPlan(ctx, clean, "test:line-only"); err != nil {
		t.Fatalf("apply empty plan: %v", err)
	}
	legacy := clean
	legacy.BackendPools = []cluster.BackendPool{{ID: "pool-legacy"}}
	legacy.Forwards = []cluster.Forward{{ID: "forward-legacy", UserID: "owner", BackendPoolID: "pool-legacy"}}
	encoded, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repository.pool.Exec(ctx, `UPDATE cluster_plan_revisions SET plan=$1 WHERE plan_id='default' AND revision=1`, encoded); err != nil {
		t.Fatalf("seed pre-release plan: %v", err)
	}
	if err := repository.Migrate(ctx); err != nil {
		t.Fatalf("remove pre-release forward: %v", err)
	}
	active, err := repository.ActiveClusterPlan(ctx, "default")
	if err != nil || active.Plan.Revision != 2 || len(active.Plan.Forwards) != 0 || len(active.Plan.BackendPools) != 0 {
		t.Fatalf("cleaned active plan=%+v err=%v", active, err)
	}
}

func TestSQLiteStoreEnrollmentPublishUsageAndBackup(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	databasePath := filepath.Join(t.TempDir(), "l4way.db")
	repository, err := Open(ctx, databasePath)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if err := repository.Migrate(ctx); err != nil {
		t.Fatalf("migration is not idempotent: %v", err)
	}
	token, _, err := repository.CreateEnrollmentToken(ctx, "node-a", 10*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := securechannel.GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	keyRecord, err := repository.CompleteEnrollment(ctx, "node-a", token, identity.Public)
	if err != nil {
		t.Fatal(err)
	}
	if keyRecord.Fingerprint != securechannel.Fingerprint(identity.Public) {
		t.Fatalf("unexpected key fingerprint: %s", keyRecord.Fingerprint)
	}
	if _, _, err := repository.CreateEnrollmentToken(ctx, "node-a", 10*time.Minute); !errors.Is(err, ErrNodeAlreadyEnrolled) {
		t.Fatalf("second enrollment token error=%v, want ErrNodeAlreadyEnrolled", err)
	}
	if err := repository.AuthorizeNodeKey(ctx, "node-a", identity.Public, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	if err := repository.RecordHello(ctx, HelloRecord{
		NodeID: "node-a", KeyFingerprint: keyRecord.Fingerprint, AgentVersion: "test",
		Capabilities: capabilities, ObservedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	desired := sqliteTestDesired()
	snapshot, err := repository.PublishDesired(ctx, "node-a", desired, nil)
	if err != nil {
		t.Fatal(err)
	}
	latest, exists, err := repository.LatestSnapshot(ctx, "node-a")
	if err != nil || !exists || latest.Generation != snapshot.Generation || latest.DesiredChecksum != snapshot.DesiredChecksum {
		t.Fatalf("latest snapshot=%+v exists=%v err=%v", latest, exists, err)
	}
	programChecksum := strings.Repeat("b", 64)
	if err := repository.RecordApplyResult(ctx, ApplyRecord{
		NodeID: "node-a", Generation: snapshot.Generation, DesiredChecksum: snapshot.DesiredChecksum,
		ProgramChecksum: programChecksum, Status: "applied", ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(),
		ObservedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	batch := usage.Batch{
		NodeID: "node-a", Epoch: strings.Repeat("c", 64), Sequence: 1,
		Generation: snapshot.Generation, ObservedAt: time.Now().UTC(),
		Deltas: []usage.Delta{{ForwardID: "web", Protocol: spec.ProtocolTCP, Direction: spec.DirectionUpload, ResourceVersion: 1, Packets: 2, Bytes: 200}},
	}
	if err := repository.RecordUsageBatch(ctx, batch); err != nil {
		t.Fatal(err)
	}
	if err := repository.RecordUsageBatch(ctx, batch); err != nil {
		t.Fatalf("duplicate usage batch is not idempotent: %v", err)
	}
	summary, err := repository.ReadUsageSummary(ctx, "user-a", batch.ObservedAt.Add(-time.Hour), batch.ObservedAt.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if summary.TotalBytes != 200 || summary.UploadBytes != 200 || summary.DownloadBytes != 0 || len(summary.Series) != 1 || summary.Series[0].TotalBytes != 200 || summary.Series[0].UploadBytes != 200 ||
		len(summary.ByForward) != 1 || summary.ByForward[0].ForwardID != "web" ||
		len(summary.ByNode) != 1 || summary.ByNode[0].NodeID != "node-a" || summary.ByNode[0].TotalBytes != 200 || summary.ByNode[0].UploadBytes != 200 {
		t.Fatalf("usage summary = %+v", summary)
	}
	events, err := repository.ClaimOutbox(ctx, "single-controller", 10, 15*time.Second)
	if err != nil || len(events) == 0 {
		t.Fatalf("claim outbox events=%+v err=%v", events, err)
	}
	for _, event := range events {
		if err := repository.MarkOutboxDelivered(ctx, "single-controller", event.ID); err != nil {
			t.Fatal(err)
		}
	}
	backupPath := filepath.Join(t.TempDir(), "snapshot.db")
	if err := repository.BackupTo(ctx, backupPath); err != nil {
		t.Fatal(err)
	}
	backupStore, err := Open(ctx, backupPath)
	if err != nil {
		t.Fatal(err)
	}
	defer backupStore.Close()
	if err := backupStore.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	backupSnapshot, exists, err := backupStore.LatestSnapshot(ctx, "node-a")
	if err != nil || !exists || backupSnapshot.DesiredChecksum != snapshot.DesiredChecksum {
		t.Fatalf("backup snapshot=%+v exists=%v err=%v", backupSnapshot, exists, err)
	}
}

func TestSQLiteStoreNodeRevocationInvalidatesIdentityAndEnrollment(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "revocation.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	token, _, err := repository.CreateEnrollmentToken(ctx, "node-revoked", 10*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := securechannel.GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repository.CompleteEnrollment(ctx, "node-revoked", token, identity.Public); err != nil {
		t.Fatal(err)
	}
	if err := repository.AuthorizeNodeKey(ctx, "node-revoked", identity.Public, time.Now().UTC()); err != nil {
		t.Fatalf("authorize enrolled node: %v", err)
	}

	revokedAt := time.Now().UTC()
	if err := repository.RevokeNode(ctx, "node-revoked", revokedAt); err != nil {
		t.Fatalf("revoke node: %v", err)
	}
	if err := repository.RevokeNode(ctx, "node-revoked", revokedAt.Add(time.Minute)); err != nil {
		t.Fatalf("repeat node revocation is not idempotent: %v", err)
	}
	if err := repository.AuthorizeNodeKey(ctx, "node-revoked", identity.Public, time.Now().UTC()); !errors.Is(err, ErrNodeRevoked) {
		t.Fatalf("revoked node authorization error = %v, want ErrNodeRevoked", err)
	}
	if _, _, err := repository.CreateEnrollmentToken(ctx, "node-revoked", 10*time.Minute); !errors.Is(err, ErrNodeRevoked) {
		t.Fatalf("revoked node enrollment error = %v, want ErrNodeRevoked", err)
	}
}

func TestSQLiteClusterPlanScheduling(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "cluster.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	for index, nodeID := range []string{"node-a", "node-b"} {
		token, _, err := repository.CreateEnrollmentToken(ctx, nodeID, 10*time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		identity, _ := securechannel.GenerateKeyPair()
		record, err := repository.CompleteEnrollment(ctx, nodeID, token, identity.Public)
		if err != nil {
			t.Fatal(err)
		}
		wireGuardKey := "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="
		if index == 1 {
			wireGuardKey = "AgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fICE="
		}
		if err := repository.RecordHello(ctx, HelloRecord{
			NodeID: nodeID, KeyFingerprint: record.Fingerprint, AgentVersion: "test",
			Capabilities: capabilities, WireGuardPublicKey: wireGuardKey, ObservedAt: time.Now().UTC(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	encoded, err := os.ReadFile(filepath.Join("..", "..", "..", "examples", "cluster-plan.json"))
	if err != nil {
		t.Fatal(err)
	}
	plan, err := cluster.DecodePlanJSON(encoded)
	if err != nil {
		t.Fatal(err)
	}
	result, err := repository.ApplyClusterPlan(ctx, plan, "owner:test")
	if err != nil {
		t.Fatal(err)
	}
	if !result.Scheduled || result.RolloutID == 0 || len(result.Placements) != 1 {
		t.Fatalf("cluster plan was not scheduled: %+v", result)
	}
	status, err := repository.ClusterStatus(ctx, plan.ID)
	if err != nil {
		t.Fatal(err)
	}
	if status.ActiveRevision != plan.Revision || status.LatestRolloutID != result.RolloutID {
		t.Fatalf("unexpected cluster status: %+v", status)
	}
	for attempt := 0; attempt < 12 && status.LatestRollout != "completed"; attempt++ {
		pending, err := repository.pool.Query(ctx, `SELECT node_id,generation,desired_checksum FROM cluster_rollout_nodes WHERE rollout_id=$1 AND status='pending' ORDER BY stage_order,node_id`, result.RolloutID)
		if err != nil {
			t.Fatal(err)
		}
		type pendingACK struct {
			nodeID     string
			generation int64
			checksum   string
		}
		var acknowledgements []pendingACK
		for pending.Next() {
			var acknowledgement pendingACK
			if err := pending.Scan(&acknowledgement.nodeID, &acknowledgement.generation, &acknowledgement.checksum); err != nil {
				pending.Close()
				t.Fatal(err)
			}
			acknowledgements = append(acknowledgements, acknowledgement)
		}
		pending.Close()
		for _, acknowledgement := range acknowledgements {
			if err := repository.RecordApplyResult(ctx, ApplyRecord{
				NodeID: acknowledgement.nodeID, Generation: uint64(acknowledgement.generation),
				DesiredChecksum: acknowledgement.checksum, ProgramChecksum: strings.Repeat("d", 64),
				Status: "applied", ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(), ObservedAt: time.Now().UTC(),
			}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := repository.AdvanceClusterRollouts(ctx, "single-controller", 10, time.Now().UTC()); err != nil {
			t.Fatal(err)
		}
		status, err = repository.ClusterStatus(ctx, plan.ID)
		if err != nil {
			t.Fatal(err)
		}
	}
	if status.LatestRollout != "completed" {
		t.Fatalf("SQLite rollout did not complete: %+v", status)
	}
}

func TestSQLiteClusterReconcilePublishesCompilerStateDriftWithoutPlacementChange(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "compiler-drift.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	for _, nodeID := range []string{"node-a", "node-b"} {
		token, _, err := repository.CreateEnrollmentToken(ctx, nodeID, 10*time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		identity, err := securechannel.GenerateKeyPair()
		if err != nil {
			t.Fatal(err)
		}
		record, err := repository.CompleteEnrollment(ctx, nodeID, token, identity.Public)
		if err != nil {
			t.Fatal(err)
		}
		if err := repository.RecordHello(ctx, HelloRecord{
			NodeID: nodeID, KeyFingerprint: record.Fingerprint, AgentVersion: "test",
			Capabilities: capabilities, ObservedAt: time.Now().UTC(),
		}); err != nil {
			t.Fatal(err)
		}
	}

	plan := cluster.Plan{
		SchemaVersion: cluster.PlanSchemaVersionV1, ID: "compiler-drift", Revision: 1, NodeOfflineAfterSeconds: 90,
		Nodes: []cluster.Node{
			{
				ID: "node-a", Enabled: true, Roles: []cluster.NodeRole{cluster.RoleIngress}, FailureDomain: "zone-a",
				Capacity: cluster.Capacity{MaxForwards: 100},
				FabricLinks: []cluster.FabricLink{{
					ID: "fabric-ab", PeerNodeID: "node-b", Transport: spec.FabricDirectL3, Interface: "l4wayl3a",
					LocalAddress: netip.MustParsePrefix("10.250.0.0/31"), PeerAddress: netip.MustParseAddr("10.250.0.1"),
					MTU: 1500, RoutingID: 100, Trusted: true, ResourceVersion: 1,
				}},
			},
			{
				ID: "node-b", Enabled: true, Roles: []cluster.NodeRole{cluster.RoleExit}, FailureDomain: "zone-b",
				Capacity: cluster.Capacity{MaxForwards: 100},
				FabricLinks: []cluster.FabricLink{{
					ID: "fabric-ba", PeerNodeID: "node-a", Transport: spec.FabricDirectL3, Interface: "l4wayl3b",
					LocalAddress: netip.MustParsePrefix("10.250.0.1/31"), PeerAddress: netip.MustParseAddr("10.250.0.0"),
					MTU: 1500, RoutingID: 101, Trusted: true, ResourceVersion: 1,
				}},
			},
		},
	}
	initial, err := repository.ApplyClusterPlan(ctx, plan, "owner:test")
	if err != nil {
		t.Fatal(err)
	}
	if !initial.Scheduled || initial.RolloutID == 0 || len(initial.Placements) != 0 {
		t.Fatalf("fabric-only plan was not scheduled as expected: %+v", initial)
	}
	completeStoreTestRollout(t, ctx, repository, initial.RolloutID)

	// Simulate the state left by an older Controller compiler: the active plan
	// and placements are unchanged, but the last published node snapshots do not
	// contain the configured Fabric links.
	for _, nodeID := range []string{"node-a", "node-b"} {
		tx, err := repository.pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var current int64
		if err := tx.QueryRow(ctx, `SELECT desired_generation FROM nodes WHERE id=$1`, nodeID).Scan(&current); err != nil {
			tx.Rollback(ctx)
			t.Fatal(err)
		}
		stale := spec.DesiredState{
			SchemaVersion: spec.CurrentSchemaVersion, NodeID: nodeID, Generation: 1,
			ManagementDomain: "cluster:" + plan.ID,
		}
		snapshot, err := repository.publishDesiredTx(ctx, tx, nodeID, current, stale, nil)
		if err != nil {
			tx.Rollback(ctx)
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		if err := repository.RecordApplyResult(ctx, ApplyRecord{
			NodeID: nodeID, Generation: snapshot.Generation, DesiredChecksum: snapshot.DesiredChecksum,
			ProgramChecksum: strings.Repeat("a", 64), Status: "applied",
			ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(), ObservedAt: time.Now().UTC(),
		}); err != nil {
			t.Fatal(err)
		}
	}

	now := time.Now().UTC()
	if _, err := repository.pool.Exec(ctx, `UPDATE cluster_plans SET reconcile_after=$2 WHERE id=$1`, plan.ID, now); err != nil {
		t.Fatal(err)
	}
	published, err := repository.ReconcileClusterPlans(ctx, "single-controller", 10, now.Add(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if published != 1 {
		t.Fatalf("compiler state drift published %d rollouts, want 1", published)
	}

	var rolloutID int64
	var action string
	if err := repository.pool.QueryRow(ctx, `SELECT id,action FROM cluster_rollouts WHERE plan_id=$1 ORDER BY id DESC LIMIT 1`, plan.ID).Scan(&rolloutID, &action); err != nil {
		t.Fatal(err)
	}
	if rolloutID == initial.RolloutID || action != "health_reconcile" {
		t.Fatalf("unexpected compiler drift rollout: id=%d action=%q initial=%d", rolloutID, action, initial.RolloutID)
	}
	rows, err := repository.pool.Query(ctx, `SELECT node_id,desired_state FROM cluster_rollout_nodes WHERE rollout_id=$1 ORDER BY node_id`, rolloutID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	found := 0
	for rows.Next() {
		var nodeID string
		var encoded []byte
		if err := rows.Scan(&nodeID, &encoded); err != nil {
			t.Fatal(err)
		}
		desired, err := spec.DecodeDesiredJSON(encoded)
		if err != nil {
			t.Fatal(err)
		}
		if len(desired.FabricLinks) != 1 {
			t.Fatalf("reconciled node %s has no configured Fabric link: %+v", nodeID, desired)
		}
		found++
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if found != 2 {
		t.Fatalf("compiler drift rollout has %d node targets, want 2", found)
	}
}

func TestSQLitePendingNodeCanBootstrapInitialClusterPlan(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "bootstrap.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	created, err := repository.EnsurePendingNode(ctx, "node-a")
	if err != nil || !created {
		t.Fatalf("ensure pending node created=%v err=%v", created, err)
	}
	created, err = repository.EnsurePendingNode(ctx, "node-a")
	if err != nil || created {
		t.Fatalf("second ensure pending node created=%v err=%v", created, err)
	}
	plan := cluster.Plan{
		SchemaVersion:           1,
		ID:                      "default",
		Revision:                1,
		NodeOfflineAfterSeconds: 90,
		Nodes: []cluster.Node{{
			ID: "node-a", Enabled: true,
			Roles:         []cluster.NodeRole{cluster.RoleIngress, cluster.RoleExit},
			ListenIPs:     []netip.Addr{netip.MustParseAddr("192.0.2.10")},
			FailureDomain: "default",
			Capacity:      cluster.Capacity{MaxForwards: 100},
		}},
	}
	if _, err := repository.ApplyClusterPlan(ctx, plan, "installer"); err != nil {
		t.Fatalf("apply initial plan with pending node: %v", err)
	}
}

func TestTrafficQuotaPauseUpdatesActiveClusterPlan(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "quota.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	for index, nodeID := range []string{"node-a", "node-b"} {
		token, _, err := repository.CreateEnrollmentToken(ctx, nodeID, 10*time.Minute)
		if err != nil {
			t.Fatal(err)
		}
		identity, _ := securechannel.GenerateKeyPair()
		record, err := repository.CompleteEnrollment(ctx, nodeID, token, identity.Public)
		if err != nil {
			t.Fatal(err)
		}
		wireGuardKey := "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="
		if index == 1 {
			wireGuardKey = "AgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fICE="
		}
		if err := repository.RecordHello(ctx, HelloRecord{
			NodeID: nodeID, KeyFingerprint: record.Fingerprint, AgentVersion: "test",
			Capabilities: capabilities, WireGuardPublicKey: wireGuardKey, ObservedAt: time.Now().UTC(),
		}); err != nil {
			t.Fatal(err)
		}
	}

	encoded, err := os.ReadFile(filepath.Join("..", "..", "..", "examples", "cluster-plan.json"))
	if err != nil {
		t.Fatal(err)
	}
	plan, err := cluster.DecodePlanJSON(encoded)
	if err != nil {
		t.Fatal(err)
	}
	plan.Forwards[0].TrafficQuota = &spec.TrafficQuotaSpec{Bytes: 100, Policy: spec.QuotaPolicyPause}
	result, err := repository.ApplyClusterPlan(ctx, plan, "owner:test")
	if err != nil {
		t.Fatal(err)
	}
	completeStoreTestRollout(t, ctx, repository, result.RolloutID)

	var generation int64
	if err := repository.pool.QueryRow(ctx, `SELECT desired_generation FROM nodes WHERE id='node-a'`).Scan(&generation); err != nil {
		t.Fatal(err)
	}
	batch := usage.Batch{
		NodeID: "node-a", Epoch: strings.Repeat("e", 64), Sequence: 1,
		Generation: uint64(generation), ObservedAt: time.Now().UTC(),
		Deltas: []usage.Delta{{
			ForwardID: "web", Protocol: spec.ProtocolTCP, Direction: spec.DirectionUpload,
			ResourceVersion: 1, Packets: 1, Bytes: 60,
		}},
	}
	if err := repository.RecordUsageBatch(ctx, batch); err != nil {
		t.Fatal(err)
	}
	if _, err := repository.pool.Exec(ctx, `
INSERT INTO usage_rollups(node_id,forward_id,user_id,protocol,direction,packets,bytes)
VALUES ('node-b','web','user-a','tcp','upload',1,40)`); err != nil {
		t.Fatal(err)
	}
	paused, err := repository.EnforceTrafficQuotas(ctx, "system:test", 10, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if paused != 1 {
		t.Fatalf("paused forwards = %d, want 1", paused)
	}
	active, err := repository.ActiveClusterPlan(ctx, plan.ID)
	if err != nil {
		t.Fatal(err)
	}
	if active.Plan.Revision != 2 || active.MaximumRevision != 2 {
		t.Fatalf("quota enforcement did not create revision 2: %+v", active)
	}
	forward := active.Plan.Forwards[0]
	if forward.Lifecycle != spec.LifecyclePaused || forward.ResourceVersion != 2 {
		t.Fatalf("active plan did not persist the quota pause: %+v", forward)
	}
}

func TestMonthlyTrafficQuotaPausesAndResumesAtUTCBoundary(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "monthly-quota.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	passwordHash, err := iam.HashPassword("monthly-quota-tenant-password")
	if err != nil {
		t.Fatal(err)
	}
	policy := iam.EmptyPolicy("")
	policy.TrafficQuotaMode = iam.TrafficQuotaMonthly
	policy.TrafficQuotaBytes = 100
	if _, _, _, err := repository.CreateTenant(ctx, TenantCreate{
		ID: "tenant-monthly", Name: "Monthly Tenant", Username: "monthly-tenant", DisplayName: "Monthly Tenant",
		PasswordHash: passwordHash, InitialPolicy: &policy,
	}); err != nil {
		t.Fatal(err)
	}

	token, _, err := repository.CreateEnrollmentToken(ctx, "node-a", 10*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	identity, _ := securechannel.GenerateKeyPair()
	record, err := repository.CompleteEnrollment(ctx, "node-a", token, identity.Public)
	if err != nil {
		t.Fatal(err)
	}
	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	if err := repository.RecordHello(ctx, HelloRecord{
		NodeID: "node-a", KeyFingerprint: record.Fingerprint, AgentVersion: "test", Capabilities: capabilities,
		WireGuardPublicKey: "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=", ObservedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	plan := cluster.Plan{
		SchemaVersion: cluster.PlanSchemaVersionV1, ID: "monthly-quota", Revision: 1, NodeOfflineAfterSeconds: 90,
		Nodes: []cluster.Node{{
			ID: "node-a", Enabled: true, Roles: []cluster.NodeRole{cluster.RoleIngress},
			ListenIPs: []netip.Addr{netip.MustParseAddr("198.51.100.10")}, FailureDomain: "test",
			Capacity: cluster.Capacity{MaxForwards: 100},
		}},
		BackendPools: []cluster.BackendPool{{
			ID: "pool-monthly", Backends: []cluster.Backend{{
				ID: "primary", Target: spec.Endpoint{Address: netip.MustParseAddr("192.0.2.10"), Port: 443}, ResourceVersion: 1,
			}}, ResourceVersion: 1,
		}},
		Forwards: []cluster.Forward{{
			ID: "forward-monthly", UserID: "tenant-monthly", TunnelID: "line-monthly", Protocols: []spec.Protocol{spec.ProtocolTCP},
			Listen: spec.Endpoint{Address: netip.MustParseAddr("198.51.100.10"), Port: 12000}, PathMode: spec.PathDirect,
			Ingress: cluster.NodeSelector{NodeIDs: []string{"node-a"}}, BackendPoolID: "pool-monthly",
			SNAT: spec.SNATSpec{Mode: spec.SNATMasquerade}, Lifecycle: spec.LifecycleActive, ResourceVersion: 1,
		}},
	}
	result, err := repository.ApplyClusterPlan(ctx, plan, "owner:test")
	if err != nil {
		t.Fatal(err)
	}
	completeStoreTestRollout(t, ctx, repository, result.RolloutID)

	var generation int64
	if err := repository.pool.QueryRow(ctx, `SELECT desired_generation FROM nodes WHERE id='node-a'`).Scan(&generation); err != nil {
		t.Fatal(err)
	}
	evaluatedAt := time.Now().UTC()
	if err := repository.RecordUsageBatch(ctx, usage.Batch{
		NodeID: "node-a", Epoch: strings.Repeat("f", 64), Sequence: 1, Generation: uint64(generation), ObservedAt: evaluatedAt,
		Deltas: []usage.Delta{{
			ForwardID: "forward-monthly", Protocol: spec.ProtocolTCP, Direction: spec.DirectionDownload,
			ResourceVersion: 1, Packets: 1, Bytes: 100,
		}},
	}); err != nil {
		t.Fatal(err)
	}
	paused, err := repository.EnforceTrafficQuotas(ctx, "system:test", 10, evaluatedAt)
	if err != nil || paused != 1 {
		t.Fatalf("monthly quota pause count=%d err=%v", paused, err)
	}
	active, err := repository.ActiveClusterPlan(ctx, plan.ID)
	if err != nil {
		t.Fatal(err)
	}
	forward := active.Plan.Forwards[0]
	periodStart, _ := quotaPeriodBounds(iam.TrafficQuotaMonthly, evaluatedAt)
	if forward.Lifecycle != spec.LifecyclePaused || forward.QuotaPausePeriodStart == nil || !forward.QuotaPausePeriodStart.Equal(*periodStart) {
		t.Fatalf("monthly quota pause = %+v, want a period-marked pause", forward)
	}
	var pauseRolloutID int64
	if err := repository.pool.QueryRow(ctx, `SELECT id FROM cluster_rollouts WHERE plan_id=$1 ORDER BY id DESC LIMIT 1`, plan.ID).Scan(&pauseRolloutID); err != nil {
		t.Fatal(err)
	}
	completeStoreTestRollout(t, ctx, repository, pauseRolloutID)

	resumed, err := repository.EnforceTrafficQuotas(ctx, "system:test", 10, evaluatedAt.AddDate(0, 1, 0))
	if err != nil || resumed != 0 {
		t.Fatalf("monthly quota reset returned %d, err=%v", resumed, err)
	}
	active, err = repository.ActiveClusterPlan(ctx, plan.ID)
	if err != nil {
		t.Fatal(err)
	}
	forward = active.Plan.Forwards[0]
	if forward.Lifecycle != spec.LifecycleActive || forward.QuotaPausePeriodStart != nil || forward.ResourceVersion != 3 {
		t.Fatalf("monthly quota did not resume at new UTC month: %+v", forward)
	}
}

func completeStoreTestRollout(t *testing.T, ctx context.Context, repository *Store, rolloutID int64) {
	t.Helper()
	for attempt := 0; attempt < 12; attempt++ {
		status := ""
		if err := repository.pool.QueryRow(ctx, `SELECT status FROM cluster_rollouts WHERE id=$1`, rolloutID).Scan(&status); err != nil {
			t.Fatal(err)
		}
		if status == "completed" {
			return
		}
		rows, err := repository.pool.Query(ctx, `
SELECT node_id,generation,desired_checksum
FROM cluster_rollout_nodes
WHERE rollout_id=$1 AND status='pending'
ORDER BY stage_order,node_id`, rolloutID)
		if err != nil {
			t.Fatal(err)
		}
		type pendingACK struct {
			nodeID     string
			generation int64
			checksum   string
		}
		var acknowledgements []pendingACK
		for rows.Next() {
			var acknowledgement pendingACK
			if err := rows.Scan(&acknowledgement.nodeID, &acknowledgement.generation, &acknowledgement.checksum); err != nil {
				rows.Close()
				t.Fatal(err)
			}
			acknowledgements = append(acknowledgements, acknowledgement)
		}
		if err := rows.Close(); err != nil {
			t.Fatal(err)
		}
		for _, acknowledgement := range acknowledgements {
			if err := repository.RecordApplyResult(ctx, ApplyRecord{
				NodeID: acknowledgement.nodeID, Generation: uint64(acknowledgement.generation),
				DesiredChecksum: acknowledgement.checksum, ProgramChecksum: strings.Repeat("f", 64),
				Status: "applied", ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(),
				ObservedAt: time.Now().UTC(),
			}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := repository.AdvanceClusterRollouts(ctx, "single-controller", 10, time.Now().UTC()); err != nil {
			t.Fatal(err)
		}
	}
	t.Fatalf("rollout %d did not complete", rolloutID)
}

func sqliteTestDesired() spec.DesiredState {
	return spec.DesiredState{
		SchemaVersion: spec.SchemaVersionV1, NodeID: "node-a", Generation: 1,
		Forwards: []spec.ForwardSpec{{
			ID: "web", UserID: "user-a", Protocols: []spec.Protocol{spec.ProtocolTCP}, IngressNodeID: "node-a",
			Listen:   spec.Endpoint{Address: netip.MustParseAddr("192.0.2.10"), Port: 443},
			Target:   spec.Endpoint{Address: netip.MustParseAddr("198.51.100.20"), Port: 8443},
			PathMode: spec.PathDirect, SNAT: spec.SNATSpec{Mode: spec.SNATMasquerade},
			Lifecycle: spec.LifecycleActive, ResourceVersion: 1,
		}},
	}
}
