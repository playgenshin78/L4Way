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

func TestSQLiteForwardCleanupIsDurableAndDoesNotBlockPlanEdits(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	databasePath := filepath.Join(t.TempDir(), "cleanup.db")
	repository, err := Open(ctx, databasePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := repository.Migrate(ctx); err != nil {
		repository.Close()
		t.Fatal(err)
	}
	token, _, err := repository.CreateEnrollmentToken(ctx, "node-a", 10*time.Minute)
	if err != nil {
		repository.Close()
		t.Fatal(err)
	}
	identity, err := securechannel.GenerateKeyPair()
	if err != nil {
		repository.Close()
		t.Fatal(err)
	}
	key, err := repository.CompleteEnrollment(ctx, "node-a", token, identity.Public)
	if err != nil {
		repository.Close()
		t.Fatal(err)
	}
	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	schemas, _ := json.Marshal(spec.SupportedSchemaVersions())
	if err := repository.RecordHello(ctx, HelloRecord{
		NodeID: "node-a", KeyFingerprint: key.Fingerprint, AgentVersion: "test",
		Capabilities: capabilities, SupportedSchemas: schemas, ObservedAt: time.Now().UTC(),
	}); err != nil {
		repository.Close()
		t.Fatal(err)
	}
	forward := cluster.Forward{
		ID: "forward-a", UserID: "owner", TunnelID: "line-a", Protocols: []spec.Protocol{spec.ProtocolTCP, spec.ProtocolUDP},
		Listen: spec.Endpoint{Address: netip.MustParseAddr("10.0.0.7"), Port: 8888}, PathMode: spec.PathDirect,
		Ingress: cluster.NodeSelector{NodeIDs: []string{"node-a"}}, BackendPoolID: "pool-a",
		SNAT: spec.SNATSpec{Mode: spec.SNATMasquerade}, Lifecycle: spec.LifecycleActive, ResourceVersion: 1,
	}
	unrelated := forward
	unrelated.ID = "forward-b"
	unrelated.TunnelID = "line-b"
	unrelated.Listen.Port = 8889
	unrelated.BackendPoolID = "pool-b"
	plan := cluster.Plan{
		SchemaVersion: cluster.PlanSchemaVersionV1, ID: "cleanup-plan", Revision: 1, NodeOfflineAfterSeconds: 90,
		Nodes: []cluster.Node{{
			ID: "node-a", Enabled: true, Roles: []cluster.NodeRole{cluster.RoleIngress, cluster.RoleExit},
			ListenIPs: []netip.Addr{netip.MustParseAddr("10.0.0.7")}, FailureDomain: "default", Capacity: cluster.Capacity{MaxForwards: 1000},
		}},
		BackendPools: []cluster.BackendPool{{
			ID: "pool-a", ResourceVersion: 1,
			Backends: []cluster.Backend{{ID: "primary", Target: spec.Endpoint{Address: netip.MustParseAddr("216.23.120.137"), Port: 17914}, ResourceVersion: 1}},
		}, {
			ID: "pool-b", ResourceVersion: 1,
			Backends: []cluster.Backend{{ID: "primary", Target: spec.Endpoint{Address: netip.MustParseAddr("216.23.120.139"), Port: 17915}, ResourceVersion: 1}},
		}},
		Forwards: []cluster.Forward{forward, unrelated},
	}
	initial, err := repository.ApplyClusterPlan(ctx, plan, "owner:test")
	if err != nil {
		repository.Close()
		t.Fatal(err)
	}
	completeStoreTestRollout(t, ctx, repository, initial.RolloutID)

	// Leave a normal target edit in flight. Immediate deletion must supersede
	// it instead of returning "previous configuration is syncing" forever.
	inFlight := plan.Canonical()
	inFlight.Revision = 2
	inFlight.BackendPools[0].ResourceVersion++
	inFlight.BackendPools[0].Backends[0].ResourceVersion++
	inFlight.BackendPools[0].Backends[0].Target.Address = netip.MustParseAddr("216.23.120.138")
	pending, err := repository.ApplyClusterPlan(ctx, inFlight, "owner:test")
	if err != nil || !pending.Scheduled {
		repository.Close()
		t.Fatalf("create in-flight edit: result=%+v err=%v", pending, err)
	}

	replacement := inFlight.Canonical()
	replacement.Revision = 3
	replacement.Forwards = []cluster.Forward{unrelated}
	replacement.BackendPools = []cluster.BackendPool{plan.BackendPools[1]}
	replacement.Nodes[0].Enabled = false
	// Simulate the production failure that originally made force deletion hang:
	// an unrelated Forward has no committed placement and cannot be admitted.
	// Cleanup must be an exact state transform and must not invoke the scheduler.
	if _, err := repository.pool.Exec(ctx, `DELETE FROM cluster_forward_placements WHERE plan_id=$1 AND forward_id=$2`, replacement.ID, unrelated.ID); err != nil {
		repository.Close()
		t.Fatal(err)
	}
	result, task, err := repository.ApplyClusterPlanWithForwardCleanup(ctx, replacement, "owner:test", ForwardCleanupRequest{
		ID: "cleanup-forward-a", PlanID: replacement.ID, Forward: forward, Mode: "force",
	})
	if err != nil {
		repository.Close()
		t.Fatal(err)
	}
	if !result.Scheduled || task.Status != "pending" || task.PendingNodes != 1 {
		repository.Close()
		t.Fatalf("unexpected cleanup publication: result=%+v task=%+v", result, task)
	}
	var superseded string
	if err := repository.pool.QueryRow(ctx, `SELECT status FROM cluster_rollouts WHERE id=$1`, pending.RolloutID).Scan(&superseded); err != nil || superseded != "failed" {
		repository.Close()
		t.Fatalf("in-flight rollout was not superseded: status=%q err=%v", superseded, err)
	}
	active, err := repository.ActiveClusterPlan(ctx, replacement.ID)
	if err != nil || len(active.Plan.Forwards) != 1 || active.Plan.Forwards[0].ID != unrelated.ID {
		repository.Close()
		t.Fatalf("only the requested forward should be removed: %+v err=%v", active.Plan.Forwards, err)
	}
	// Restore the unrelated committed placement so the remainder of this test
	// can continue exercising ordinary metadata edits while cleanup is pending.
	if _, err := repository.pool.Exec(ctx, `
INSERT INTO cluster_forward_placements(plan_id,forward_id,revision,ingress_node_id,backend_id,target,target_port)
VALUES ($1,$2,$3,$4,$5,$6,$7)`, replacement.ID, unrelated.ID, int64(replacement.Revision), "node-a", "primary", "216.23.120.139", 17915); err != nil {
		repository.Close()
		t.Fatal(err)
	}
	repository.Close()

	repository, err = Open(ctx, databasePath)
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	task, err = repository.ForwardCleanupTaskByID(ctx, "cleanup-forward-a")
	if err != nil || task.Status != "pending" {
		t.Fatalf("cleanup task did not survive restart: %+v err=%v", task, err)
	}
	reserved, err := repository.ForwardPortReserved(ctx, "10.0.0.7", 8888, "")
	if err != nil || !reserved {
		t.Fatalf("cleanup port was not reserved: reserved=%v err=%v", reserved, err)
	}

	// Admission metadata changes are Controller-local. They must not wait for
	// the offline Agent's cleanup ACK or migrate the former placement.
	metadata := replacement.Canonical()
	metadata.Revision = 4
	metadata.Nodes[0].Labels = map[string]string{"site": "maintenance"}
	metadata.Nodes[0].ProtocolBlocks = &spec.ProtocolBlockPolicy{HTTP: true}
	metadataResult, err := repository.ApplyClusterPlan(ctx, metadata, "owner:test")
	if err != nil {
		t.Fatalf("pending cleanup blocked unrelated plan edit: %v", err)
	}
	if !metadataResult.Scheduled {
		t.Fatal("protocol-policy edit did not publish a newer cleanup target generation")
	}
	// A previous stream can report an old generation after a newer snapshot has
	// already become authoritative. That stale failure must not overwrite the
	// cleanup node status bound to the newer target generation.
	oldCleanupSnapshot := result.Published[0]
	if err := repository.RecordApplyResult(ctx, ApplyRecord{
		NodeID: oldCleanupSnapshot.NodeID, Generation: oldCleanupSnapshot.Generation,
		DesiredChecksum: oldCleanupSnapshot.DesiredChecksum, Status: "retryable_error",
		ErrorMessage: "stale transport failure", ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_APPLY_FAILED.String(),
		ObservedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	pendingTask, err := repository.ForwardCleanupTaskByID(ctx, "cleanup-forward-a")
	if err != nil || len(pendingTask.Nodes) != 1 || pendingTask.Nodes[0].Status != "pending" || pendingTask.Nodes[0].ErrorMessage != "" {
		t.Fatalf("stale cleanup ACK changed the current target: task=%+v err=%v", pendingTask, err)
	}

	snapshot, exists, err := repository.LatestSnapshot(ctx, "node-a")
	if err != nil || !exists {
		t.Fatalf("cleanup snapshot missing: exists=%v err=%v", exists, err)
	}
	desired, err := spec.DecodeDesiredJSON(snapshot.DesiredStateJSON)
	if err != nil || len(desired.Forwards) != 1 || desired.Forwards[0].ID != unrelated.ID || len(desired.CleanupTasks) != 1 {
		t.Fatalf("cleanup desired state is wrong: %+v err=%v", desired, err)
	}
	if err := repository.RecordApplyResult(ctx, ApplyRecord{
		NodeID: "node-a", Generation: snapshot.Generation, DesiredChecksum: snapshot.DesiredChecksum,
		ProgramChecksum: strings.Repeat("e", 64), Status: "applied",
		ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(), ObservedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	task, err = repository.ForwardCleanupTaskByID(ctx, "cleanup-forward-a")
	if err != nil || task.Status != "completed" || task.PendingNodes != 0 || task.AppliedNodes != 1 {
		t.Fatalf("cleanup ACK did not complete task: %+v err=%v", task, err)
	}
	reserved, err = repository.ForwardPortReserved(ctx, "10.0.0.7", 8888, "")
	if err != nil || reserved {
		t.Fatalf("cleanup port reservation was not released: reserved=%v err=%v", reserved, err)
	}
}

func TestForwardCleanupKeepsPermanentErrorUntilEveryNodeApplies(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "cleanup-multi-node.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer repository.Close()
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	capabilities, _ := json.Marshal(shared.DefaultCapabilities())
	currentSchemas, _ := json.Marshal(spec.SupportedSchemaVersions())
	legacySchemas, _ := json.Marshal([]uint32{1, 2, 3, 4, 5})
	for index, nodeID := range []string{"node-a", "node-b"} {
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
		wireGuardKey := "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="
		schemas := currentSchemas
		if index == 1 {
			wireGuardKey = "AgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fICE="
			schemas = legacySchemas
		}
		if err := repository.RecordHello(ctx, HelloRecord{
			NodeID: nodeID, KeyFingerprint: record.Fingerprint, AgentVersion: "test",
			Capabilities: capabilities, SupportedSchemas: schemas, WireGuardPublicKey: wireGuardKey, ObservedAt: time.Now().UTC(),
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
	initial, err := repository.ApplyClusterPlan(ctx, plan, "owner:test")
	if err != nil {
		t.Fatal(err)
	}
	completeStoreTestRollout(t, ctx, repository, initial.RolloutID)

	forward := plan.Forwards[0]
	replacement := clusterPlanWithoutForward(plan, 0)
	replacement.Revision = 2
	_, task, err := repository.ApplyClusterPlanWithForwardCleanup(ctx, replacement, "owner:test", ForwardCleanupRequest{
		ID: "cleanup-web", PlanID: plan.ID, Forward: forward, Mode: "force",
	})
	if err != nil {
		t.Fatal(err)
	}
	if task.Status != "failed" || task.PendingNodes != 2 || len(task.Nodes) != 2 {
		t.Fatalf("legacy Agent was not represented as a durable failed cleanup target: %+v", task)
	}
	if task.Nodes[1].NodeID != "node-b" || task.Nodes[1].Status != "permanent_error" || task.Nodes[1].ErrorCode != "agent_upgrade_required" {
		t.Fatalf("unexpected legacy cleanup node state: %+v", task.Nodes)
	}

	for _, nodeID := range []string{"node-a", "node-b"} {
		snapshot, exists, err := repository.LatestSnapshot(ctx, nodeID)
		if err != nil || !exists {
			t.Fatalf("cleanup snapshot for %s: exists=%v err=%v", nodeID, exists, err)
		}
		if nodeID == "node-b" {
			// The upgraded Agent reconnects and can consume the already-durable
			// v6 tombstone; the operation does not need to be recreated.
			if err := repository.RecordHello(ctx, HelloRecord{
				NodeID: nodeID, AgentVersion: "test-upgraded", Capabilities: capabilities,
				SupportedSchemas: currentSchemas, WireGuardPublicKey: "AgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fICE=", ObservedAt: time.Now().UTC(),
			}); err != nil {
				t.Fatal(err)
			}
		}
		if nodeID == "node-a" {
			if err := repository.RecordApplyResult(ctx, ApplyRecord{
				NodeID: nodeID, Generation: snapshot.Generation, DesiredChecksum: snapshot.DesiredChecksum,
				Status: "retryable_error", ErrorMessage: "temporary nft lock",
				ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_APPLY_FAILED.String(), ObservedAt: time.Now().UTC(),
			}); err != nil {
				t.Fatal(err)
			}
			ordered, err := repository.ForwardCleanupTaskByID(ctx, "cleanup-web")
			if err != nil || ordered.Status != "failed" {
				t.Fatalf("retryable ACK erased another node's permanent error: %+v err=%v", ordered, err)
			}
		}
		if err := repository.RecordApplyResult(ctx, ApplyRecord{
			NodeID: nodeID, Generation: snapshot.Generation, DesiredChecksum: snapshot.DesiredChecksum,
			ProgramChecksum: strings.Repeat("f", 64), Status: "applied",
			ErrorCode: controlv1.ApplyErrorCode_APPLY_ERROR_CODE_NONE.String(), ObservedAt: time.Now().UTC(),
		}); err != nil {
			t.Fatal(err)
		}
		if nodeID == "node-a" {
			partial, err := repository.ForwardCleanupTaskByID(ctx, "cleanup-web")
			if err != nil || partial.Status != "failed" || partial.AppliedNodes != 1 || partial.PendingNodes != 1 || partial.LastError == "" {
				t.Fatalf("one successful ACK erased the other node's permanent error: %+v err=%v", partial, err)
			}
		}
	}
	completed, err := repository.ForwardCleanupTaskByID(ctx, "cleanup-web")
	if err != nil || completed.Status != "completed" || completed.AppliedNodes != 2 || completed.PendingNodes != 0 {
		t.Fatalf("upgraded node did not finish the durable cleanup: %+v err=%v", completed, err)
	}

	secondPlan := plan.Canonical()
	secondPlan.Revision = 3
	secondPlan.Forwards[0].ID = "web-abandon"
	secondPlan.Forwards[0].ResourceVersion = 1
	second, err := repository.ApplyClusterPlan(ctx, secondPlan, "owner:test")
	if err != nil {
		t.Fatal(err)
	}
	completeStoreTestRollout(t, ctx, repository, second.RolloutID)
	secondReplacement := clusterPlanWithoutForward(secondPlan, 0)
	secondReplacement.Revision = 4
	_, abandonedTask, err := repository.ApplyClusterPlanWithForwardCleanup(ctx, secondReplacement, "owner:test", ForwardCleanupRequest{
		ID: "cleanup-abandon", PlanID: plan.ID, Forward: secondPlan.Forwards[0], Mode: "force",
	})
	if err != nil || abandonedTask.Status != "pending" {
		t.Fatalf("create cleanup to abandon: task=%+v err=%v", abandonedTask, err)
	}
	abandoned, err := repository.AbandonForwardCleanupTask(ctx, "cleanup-abandon", time.Now().UTC())
	if err != nil || abandoned.Status != "abandoned" {
		t.Fatalf("abandon cleanup: task=%+v err=%v", abandoned, err)
	}
	for _, nodeID := range []string{"node-a", "node-b"} {
		snapshot, exists, err := repository.LatestSnapshot(ctx, nodeID)
		if err != nil || !exists {
			t.Fatalf("read post-abandon snapshot for %s: exists=%v err=%v", nodeID, exists, err)
		}
		desired, err := spec.DecodeDesiredJSON(snapshot.DesiredStateJSON)
		if err != nil {
			t.Fatal(err)
		}
		for _, cleanup := range desired.CleanupTasks {
			if cleanup.ID == "cleanup-abandon" {
				t.Fatalf("abandoned tombstone remained in latest desired state on %s: %+v", nodeID, desired.CleanupTasks)
			}
		}
	}
	reserved, err := repository.ForwardPortReserved(ctx, secondPlan.Forwards[0].Listen.Address.String(), secondPlan.Forwards[0].Listen.Port, "")
	if err != nil || reserved {
		t.Fatalf("abandoned cleanup kept the port reserved: reserved=%v err=%v", reserved, err)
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
