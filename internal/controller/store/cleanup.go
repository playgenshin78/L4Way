package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"sort"
	"strings"
	"time"

	"l4way.local/l4way/internal/cluster"
	"l4way.local/l4way/internal/spec"
)

var ErrForwardCleanupNotFound = errors.New("forward cleanup task does not exist")

type ForwardCleanupRequest struct {
	ID      string
	PlanID  string
	Forward cluster.Forward
	Mode    string
}

type ForwardCleanupTask struct {
	ID              string               `json:"id"`
	PlanID          string               `json:"plan_id"`
	ForwardID       string               `json:"forward_id"`
	UserID          string               `json:"user_id"`
	LineID          string               `json:"line_id"`
	Mode            string               `json:"mode"`
	Status          string               `json:"status"`
	ListenAddress   string               `json:"listen_address"`
	ListenPort      uint16               `json:"listen_port"`
	Protocols       []spec.Protocol      `json:"protocols"`
	ResourceVersion uint64               `json:"resource_version"`
	PendingNodes    int                  `json:"pending_nodes"`
	AppliedNodes    int                  `json:"applied_nodes"`
	LastError       string               `json:"last_error,omitempty"`
	CreatedAt       time.Time            `json:"created_at"`
	UpdatedAt       time.Time            `json:"updated_at"`
	CompletedAt     *time.Time           `json:"completed_at,omitempty"`
	Nodes           []ForwardCleanupNode `json:"nodes"`
}

type ForwardCleanupNode struct {
	NodeID           string     `json:"node_id"`
	TargetGeneration *uint64    `json:"target_generation,omitempty"`
	Status           string     `json:"status"`
	ErrorCode        string     `json:"error_code,omitempty"`
	ErrorMessage     string     `json:"error_message,omitempty"`
	AppliedAt        *time.Time `json:"applied_at,omitempty"`
}

func NewForwardCleanupID() (string, error) {
	var value [12]byte
	if _, err := rand.Read(value[:]); err != nil {
		return "", fmt.Errorf("generate cleanup identity: %w", err)
	}
	return "cleanup_" + hex.EncodeToString(value[:]), nil
}

// ApplyClusterPlanWithForwardCleanup removes the Forward from the immutable
// active plan and creates durable per-node cleanup tombstones in the same
// transaction. Its publication rollout is detached immediately: an offline
// node retains pending work without blocking unrelated management changes.
func (s *Store) ApplyClusterPlanWithForwardCleanup(ctx context.Context, plan cluster.Plan, actor string, request ForwardCleanupRequest) (ClusterApplyResult, ForwardCleanupTask, error) {
	if err := spec.ValidateIdentifier("cleanup_id", request.ID); err != nil {
		return ClusterApplyResult{}, ForwardCleanupTask{}, err
	}
	if request.PlanID != plan.ID || request.PlanID == "" {
		return ClusterApplyResult{}, ForwardCleanupTask{}, errors.New("cleanup plan identity mismatch")
	}
	if request.Mode != "force" && request.Mode != "drain" {
		return ClusterApplyResult{}, ForwardCleanupTask{}, errors.New("cleanup mode must be force or drain")
	}
	if request.Forward.ID == "" || request.Forward.UserID == "" || request.Forward.TunnelID == "" || request.Forward.ResourceVersion == 0 {
		return ClusterApplyResult{}, ForwardCleanupTask{}, errors.New("cleanup forward snapshot is incomplete")
	}
	for _, forward := range plan.Forwards {
		if forward.ID == request.Forward.ID {
			return ClusterApplyResult{}, ForwardCleanupTask{}, errors.New("cleanup forward must be absent from the replacement plan")
		}
	}

	options := clusterApplyOptions{
		supersedeActiveRollout: request.Mode == "force",
		cleanupPublication:     &request,
		beforeSchedule: func(ctx context.Context, tx *transaction, _ cluster.Plan) error {
			return createForwardCleanupTx(ctx, tx, request)
		},
		afterSchedule: func(ctx context.Context, tx *transaction, _ cluster.Plan, result *ClusterApplyResult, now time.Time) error {
			return detachForwardCleanupRolloutTx(ctx, tx, request, result, now)
		},
	}
	result, err := s.applyClusterPlan(ctx, plan, actor, options)
	if err != nil {
		return ClusterApplyResult{}, ForwardCleanupTask{}, err
	}
	task, err := s.ForwardCleanupTaskByID(ctx, request.ID)
	if err != nil {
		return ClusterApplyResult{}, ForwardCleanupTask{}, err
	}
	return result, task, nil
}

// scheduleForwardCleanupTx is intentionally not a cluster scheduling pass.
// Immediate deletion must remain possible when another Forward is currently
// unplaceable, and it must never migrate unrelated traffic. The Controller
// starts from each affected node's already-published Desired State, removes
// exactly the deleted Forward, and adds the durable cleanup tombstone that was
// captured from that same node. Admission, health, role, capacity and failure
// domain rules are therefore irrelevant to this emergency operation.
func (s *Store) scheduleForwardCleanupTx(
	ctx context.Context,
	tx *transaction,
	plan cluster.Plan,
	actor string,
	request ForwardCleanupRequest,
	previousRevision uint64,
	now time.Time,
) (ClusterApplyResult, error) {
	rows, err := tx.Query(ctx, `
SELECT c.node_id,n.desired_generation
FROM forward_cleanup_nodes c
JOIN nodes n ON n.id=c.node_id
WHERE c.task_id=$1
ORDER BY c.node_id`, request.ID)
	if err != nil {
		return ClusterApplyResult{}, fmt.Errorf("read cleanup publication targets: %w", err)
	}
	type target struct {
		nodeID     string
		generation int64
	}
	var targets []target
	for rows.Next() {
		var value target
		if err := rows.Scan(&value.nodeID, &value.generation); err != nil {
			rows.Close()
			return ClusterApplyResult{}, fmt.Errorf("scan cleanup publication target: %w", err)
		}
		targets = append(targets, value)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return ClusterApplyResult{}, fmt.Errorf("iterate cleanup publication targets: %w", err)
	}
	if err := rows.Close(); err != nil {
		return ClusterApplyResult{}, fmt.Errorf("close cleanup publication targets: %w", err)
	}

	current := make(map[string]spec.DesiredState, len(targets))
	desired := make(map[string]spec.DesiredState, len(targets))
	currentGenerations := make(map[string]int64, len(targets))
	poolStillUsed := false
	for _, forward := range plan.Forwards {
		if forward.BackendPoolID == request.Forward.BackendPoolID {
			poolStillUsed = true
			break
		}
	}
	expectedDomain := "cluster:" + plan.ID
	for _, cleanupTarget := range targets {
		state := spec.DesiredState{
			SchemaVersion:    spec.CurrentSchemaVersion,
			NodeID:           cleanupTarget.nodeID,
			Generation:       1,
			ManagementDomain: expectedDomain,
		}
		if cleanupTarget.generation > 0 {
			var encoded []byte
			if err := tx.QueryRow(ctx, `SELECT desired_state FROM node_generations WHERE node_id=$1 AND generation=$2`, cleanupTarget.nodeID, cleanupTarget.generation).Scan(&encoded); err != nil {
				return ClusterApplyResult{}, fmt.Errorf("read current cleanup state for node %s: %w", cleanupTarget.nodeID, err)
			}
			state, err = spec.DecodeDesiredJSON(encoded)
			if err != nil {
				return ClusterApplyResult{}, fmt.Errorf("decode current cleanup state for node %s: %w", cleanupTarget.nodeID, err)
			}
			if state.ManagementDomain != "" && state.ManagementDomain != expectedDomain {
				return ClusterApplyResult{}, fmt.Errorf("%w: node %s is owned by %q", ErrManagementConflict, cleanupTarget.nodeID, state.ManagementDomain)
			}
		}
		state.SchemaVersion = spec.CurrentSchemaVersion
		state.NodeID = cleanupTarget.nodeID
		state.Generation = 1
		state.ManagementDomain = expectedDomain
		state = state.Canonical()
		current[cleanupTarget.nodeID] = state
		currentGenerations[cleanupTarget.nodeID] = cleanupTarget.generation

		state.CleanupTasks = nil
		keptForwards := make([]spec.ForwardSpec, 0, len(state.Forwards))
		for _, forward := range state.Forwards {
			if forward.ID != request.Forward.ID {
				keptForwards = append(keptForwards, forward)
			}
		}
		state.Forwards = keptForwards
		if !poolStillUsed {
			keptChecks := make([]spec.HealthCheckSpec, 0, len(state.HealthChecks))
			for _, check := range state.HealthChecks {
				if check.PoolID != request.Forward.BackendPoolID {
					keptChecks = append(keptChecks, check)
				}
			}
			state.HealthChecks = keptChecks
		}
		ingressUsers := make(map[string]struct{})
		for _, forward := range state.Forwards {
			if forward.IngressNodeID == cleanupTarget.nodeID {
				ingressUsers[forward.UserID] = struct{}{}
			}
		}
		keptPolicies := make([]spec.UserPolicySpec, 0, len(state.UserPolicies))
		for _, policy := range state.UserPolicies {
			if _, used := ingressUsers[policy.UserID]; used {
				keptPolicies = append(keptPolicies, policy)
			}
		}
		state.UserPolicies = keptPolicies
		desired[cleanupTarget.nodeID] = state.Canonical()
	}
	// Rebuild the tombstone list from the database instead of copying the
	// previous snapshot. This includes older pending cleanup work exactly once.
	if err := loadForwardCleanupDesired(ctx, tx, plan.ID, desired); err != nil {
		return ClusterApplyResult{}, err
	}

	changed := changedDesiredStates(current, desired)
	nodeIDs := make([]string, 0, len(changed))
	for nodeID := range changed {
		nodeIDs = append(nodeIDs, nodeID)
	}
	sort.Strings(nodeIDs)
	published := make([]SnapshotRecord, 0, len(nodeIDs))
	for _, nodeID := range nodeIDs {
		record, err := s.publishDesiredTx(ctx, tx, nodeID, currentGenerations[nodeID], changed[nodeID], nil)
		if err != nil {
			return ClusterApplyResult{}, fmt.Errorf("publish cleanup desired state for node %s: %w", nodeID, err)
		}
		published = append(published, record)
	}

	placements, err := loadPlacements(ctx, tx, plan.ID)
	if err != nil {
		return ClusterApplyResult{}, err
	}
	keptPlacements := make([]cluster.Placement, 0, len(placements))
	for _, placement := range placements {
		if placement.ForwardID != request.Forward.ID {
			keptPlacements = append(keptPlacements, placement)
		}
	}
	if err := resolveForwardAlertsTx(ctx, tx, plan, actor, request.Forward.ID); err != nil {
		return ClusterApplyResult{}, err
	}
	if _, err := tx.Exec(ctx, `UPDATE cluster_plans SET last_scheduled_at=$2,last_error=NULL,reconcile_after=$3,updated_at=now() WHERE id=$1`, plan.ID, now.UTC(), now.UTC().Add(5*time.Second)); err != nil {
		return ClusterApplyResult{}, fmt.Errorf("record cleanup publication: %w", err)
	}
	if err := insertClusterAudit(ctx, tx, plan.ID, plan.Revision, actor, "cluster_forward_cleanup_published", request.Forward.ID, map[string]any{
		"cleanup_task_id": request.ID, "mode": request.Mode, "nodes": nodeIDs,
	}); err != nil {
		return ClusterApplyResult{}, err
	}
	return ClusterApplyResult{
		PlanID: plan.ID, Revision: plan.Revision, Scheduled: len(published) != 0,
		Published: published, Placements: keptPlacements, PreviousRevision: previousRevision,
	}, nil
}

func resolveForwardAlertsTx(ctx context.Context, tx *transaction, plan cluster.Plan, actor, forwardID string) error {
	rows, err := tx.Query(ctx, `SELECT code FROM cluster_alerts WHERE plan_id=$1 AND forward_id=$2 AND status='active' FOR UPDATE`, plan.ID, forwardID)
	if err != nil {
		return fmt.Errorf("read cleanup forward alerts: %w", err)
	}
	var codes []string
	for rows.Next() {
		var code string
		if err := rows.Scan(&code); err != nil {
			rows.Close()
			return fmt.Errorf("scan cleanup forward alert: %w", err)
		}
		codes = append(codes, code)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return fmt.Errorf("iterate cleanup forward alerts: %w", err)
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close cleanup forward alerts: %w", err)
	}
	for _, code := range codes {
		if _, err := tx.Exec(ctx, `UPDATE cluster_alerts SET status='resolved',resolved_at=now(),updated_at=now() WHERE plan_id=$1 AND forward_id=$2 AND code=$3`, plan.ID, forwardID, code); err != nil {
			return fmt.Errorf("resolve cleanup forward alert: %w", err)
		}
		if err := insertClusterAudit(ctx, tx, plan.ID, plan.Revision, actor, "cluster_alert_resolved", forwardID, map[string]any{"code": code, "reason": "forward_deleted"}); err != nil {
			return err
		}
	}
	return nil
}

func createForwardCleanupTx(ctx context.Context, tx *transaction, request ForwardCleanupRequest) error {
	protocols, err := json.Marshal(request.Forward.Protocols)
	if err != nil {
		return fmt.Errorf("encode cleanup protocols: %w", err)
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO forward_cleanup_tasks(id,plan_id,forward_id,user_id,line_id,mode,status,listen_address,listen_port,protocols,resource_version)
VALUES ($1,$2,$3,$4,$5,$6,'publishing',$7,$8,$9,$10)`, request.ID, request.PlanID, request.Forward.ID,
		request.Forward.UserID, request.Forward.TunnelID, request.Mode, request.Forward.Listen.Address.String(), int(request.Forward.Listen.Port), protocols, int64(request.Forward.ResourceVersion)); err != nil {
		return fmt.Errorf("create forward cleanup task: %w", err)
	}

	placement, exists, err := loadForwardPlacementTx(ctx, tx, request.PlanID, request.Forward.ID)
	if err != nil {
		return err
	}
	targets, err := currentResolvedForwardsTx(ctx, tx, request.Forward.ID)
	if err != nil {
		return err
	}
	if exists {
		nodeIDs := []string{placement.IngressID}
		if placement.ExitID != "" && placement.ExitID != placement.IngressID {
			nodeIDs = append(nodeIDs, placement.ExitID)
		}
		for _, nodeID := range nodeIDs {
			if _, found := targets[nodeID]; found {
				continue
			}
			forward, found, err := latestResolvedForwardTx(ctx, tx, nodeID, request.Forward.ID)
			if err != nil {
				return err
			}
			if found {
				targets[nodeID] = forward
			}
		}
	}
	nodeIDs := make([]string, 0, len(targets))
	for nodeID := range targets {
		nodeIDs = append(nodeIDs, nodeID)
	}
	sort.Strings(nodeIDs)
	for _, nodeID := range nodeIDs {
		forward := targets[nodeID]
		encoded, err := json.Marshal(forward)
		if err != nil {
			return fmt.Errorf("encode cleanup forward for node %s: %w", nodeID, err)
		}
		cleanupStatus, cleanupCode, cleanupError, err := cleanupNodeSupportTx(ctx, tx, nodeID)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO forward_cleanup_nodes(task_id,node_id,forward_spec,status,error_code,error_message) VALUES ($1,$2,$3,$4,$5,$6)`, request.ID, nodeID, encoded, cleanupStatus, cleanupCode, cleanupError); err != nil {
			return fmt.Errorf("create cleanup target for node %s: %w", nodeID, err)
		}
	}
	return nil
}

func currentResolvedForwardsTx(ctx context.Context, tx *transaction, forwardID string) (map[string]spec.ForwardSpec, error) {
	rows, err := tx.Query(ctx, `
SELECT n.id,g.desired_state
FROM nodes n
JOIN node_generations g ON g.node_id=n.id AND g.generation=n.desired_generation
WHERE n.desired_generation>0`)
	if err != nil {
		return nil, fmt.Errorf("read current cleanup desired states: %w", err)
	}
	defer rows.Close()
	result := make(map[string]spec.ForwardSpec)
	for rows.Next() {
		var nodeID string
		var encoded []byte
		if err := rows.Scan(&nodeID, &encoded); err != nil {
			return nil, fmt.Errorf("scan current cleanup desired state: %w", err)
		}
		desired, err := spec.DecodeDesiredJSON(encoded)
		if err != nil {
			return nil, fmt.Errorf("decode current cleanup desired state for %s: %w", nodeID, err)
		}
		for _, forward := range desired.Forwards {
			if forward.ID == forwardID {
				result[nodeID] = forward
				break
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate current cleanup desired states: %w", err)
	}
	return result, nil
}

func cleanupNodeSupportTx(ctx context.Context, tx *transaction, nodeID string) (string, string, string, error) {
	var encodedCapabilities, encodedSchemas []byte
	if err := tx.QueryRow(ctx, `SELECT capabilities,supported_schema_versions FROM nodes WHERE id=$1`, nodeID).Scan(&encodedCapabilities, &encodedSchemas); err != nil {
		return "", "", "", fmt.Errorf("read cleanup support for node %s: %w", nodeID, err)
	}
	var capabilities []struct {
		Name    string `json:"name"`
		Version uint32 `json:"version"`
	}
	if err := json.Unmarshal(encodedCapabilities, &capabilities); err != nil {
		return "", "", "", fmt.Errorf("decode cleanup capabilities for node %s: %w", nodeID, err)
	}
	forceDelete := false
	for _, capability := range capabilities {
		if capability.Name == "nft.force-delete" && capability.Version >= 1 {
			forceDelete = true
			break
		}
	}
	var schemas []uint32
	if err := json.Unmarshal(encodedSchemas, &schemas); err != nil {
		return "", "", "", fmt.Errorf("decode cleanup schemas for node %s: %w", nodeID, err)
	}
	currentSchema := false
	for _, schema := range schemas {
		if schema == spec.CurrentSchemaVersion {
			currentSchema = true
			break
		}
	}
	if !forceDelete || !currentSchema {
		return "permanent_error", "agent_upgrade_required", "Agent 版本过旧，不支持可靠立即删除；升级 Agent 后会自动继续清理", nil
	}
	return "pending", "", "", nil
}

func loadForwardPlacementTx(ctx context.Context, tx *transaction, planID, forwardID string) (cluster.Placement, bool, error) {
	var placement cluster.Placement
	var exitID, fabricIn, fabricOut sql.NullString
	var target string
	var port int
	err := tx.QueryRow(ctx, `
SELECT forward_id,ingress_node_id,exit_node_id,backend_id,target,target_port,fabric_in_id,fabric_out_id
FROM cluster_forward_placements WHERE plan_id=$1 AND forward_id=$2 FOR UPDATE`, planID, forwardID).Scan(
		&placement.ForwardID, &placement.IngressID, &exitID, &placement.BackendID, &target, &port, &fabricIn, &fabricOut)
	if errors.Is(err, sql.ErrNoRows) {
		return cluster.Placement{}, false, nil
	}
	if err != nil {
		return cluster.Placement{}, false, fmt.Errorf("read cleanup placement: %w", err)
	}
	address, err := netip.ParseAddr(target)
	if err != nil {
		return cluster.Placement{}, false, fmt.Errorf("parse cleanup placement target: %w", err)
	}
	placement.ExitID = exitID.String
	placement.Target = spec.Endpoint{Address: address.Unmap(), Port: uint16(port)}
	placement.FabricInID = fabricIn.String
	placement.FabricOutID = fabricOut.String
	placement.PathMode = spec.PathDirect
	if placement.ExitID != "" {
		placement.PathMode = spec.PathViaExit
	}
	return placement, true, nil
}

func latestResolvedForwardTx(ctx context.Context, tx *transaction, nodeID, forwardID string) (spec.ForwardSpec, bool, error) {
	rows, err := tx.Query(ctx, `SELECT desired_state FROM node_generations WHERE node_id=$1 ORDER BY generation DESC`, nodeID)
	if err != nil {
		return spec.ForwardSpec{}, false, fmt.Errorf("read cleanup desired history for node %s: %w", nodeID, err)
	}
	defer rows.Close()
	for rows.Next() {
		var encoded []byte
		if err := rows.Scan(&encoded); err != nil {
			return spec.ForwardSpec{}, false, fmt.Errorf("scan cleanup desired history for node %s: %w", nodeID, err)
		}
		desired, err := spec.DecodeDesiredJSON(encoded)
		if err != nil {
			return spec.ForwardSpec{}, false, fmt.Errorf("decode cleanup desired history for node %s: %w", nodeID, err)
		}
		for _, forward := range desired.Forwards {
			if forward.ID == forwardID {
				return forward, true, nil
			}
		}
	}
	if err := rows.Err(); err != nil {
		return spec.ForwardSpec{}, false, fmt.Errorf("iterate cleanup desired history for node %s: %w", nodeID, err)
	}
	return spec.ForwardSpec{}, false, nil
}

func detachForwardCleanupRolloutTx(ctx context.Context, tx *transaction, request ForwardCleanupRequest, result *ClusterApplyResult, now time.Time) error {
	var targets int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM forward_cleanup_nodes WHERE task_id=$1`, request.ID).Scan(&targets); err != nil {
		return fmt.Errorf("count cleanup targets: %w", err)
	}
	if targets == 0 {
		if _, err := tx.Exec(ctx, `UPDATE forward_cleanup_tasks SET status='completed',completed_at=$2,updated_at=$2 WHERE id=$1`, request.ID, now); err != nil {
			return fmt.Errorf("complete empty cleanup task: %w", err)
		}
	} else {
		if !result.Scheduled || len(result.Published) == 0 || result.LastError != "" {
			return errors.New("cleanup desired state could not be published")
		}
		published := make(map[string]uint64, len(result.Published))
		for _, snapshot := range result.Published {
			published[snapshot.NodeID] = snapshot.Generation
		}
		rows, err := tx.Query(ctx, `SELECT node_id FROM forward_cleanup_nodes WHERE task_id=$1 ORDER BY node_id`, request.ID)
		if err != nil {
			return fmt.Errorf("read cleanup generation targets: %w", err)
		}
		var nodeIDs []string
		for rows.Next() {
			var nodeID string
			if err := rows.Scan(&nodeID); err != nil {
				rows.Close()
				return fmt.Errorf("scan cleanup generation target: %w", err)
			}
			nodeIDs = append(nodeIDs, nodeID)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return fmt.Errorf("iterate cleanup generation targets: %w", err)
		}
		if err := rows.Close(); err != nil {
			return fmt.Errorf("close cleanup generation targets: %w", err)
		}
		for _, nodeID := range nodeIDs {
			generation, exists := published[nodeID]
			if !exists || generation == 0 {
				return fmt.Errorf("cleanup desired state was not published to node %s", nodeID)
			}
			if _, err := tx.Exec(ctx, `UPDATE forward_cleanup_nodes SET target_generation=$3 WHERE task_id=$1 AND node_id=$2`, request.ID, nodeID, int64(generation)); err != nil {
				return fmt.Errorf("bind cleanup generation for node %s: %w", nodeID, err)
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE forward_cleanup_tasks SET status='pending',updated_at=$2 WHERE id=$1`, request.ID, now); err != nil {
			return fmt.Errorf("mark cleanup task pending: %w", err)
		}
		var unsupported int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM forward_cleanup_nodes WHERE task_id=$1 AND status='permanent_error'`, request.ID).Scan(&unsupported); err != nil {
			return fmt.Errorf("count unsupported cleanup nodes: %w", err)
		}
		if unsupported != 0 {
			if _, err := tx.Exec(ctx, `UPDATE forward_cleanup_tasks SET status='failed',last_error='Agent 版本过旧；升级 Agent 后会自动继续清理',updated_at=$2 WHERE id=$1`, request.ID, now); err != nil {
				return fmt.Errorf("mark cleanup task upgrade required: %w", err)
			}
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM cluster_forward_placements WHERE plan_id=$1 AND forward_id=$2`, request.PlanID, request.Forward.ID); err != nil {
		return fmt.Errorf("retire cleaned forward placement: %w", err)
	}
	return nil
}

func loadForwardCleanupDesired(ctx context.Context, tx *transaction, planID string, desired map[string]spec.DesiredState) error {
	rows, err := tx.Query(ctx, `
SELECT n.task_id,n.node_id,n.forward_spec
FROM forward_cleanup_nodes n
JOIN forward_cleanup_tasks t ON t.id=n.task_id
WHERE t.plan_id=$1 AND t.status IN ('publishing','pending','failed')
  AND n.status NOT IN ('applied','abandoned')
ORDER BY n.node_id,n.task_id`, planID)
	if err != nil {
		return fmt.Errorf("load forward cleanup desired state: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var taskID, nodeID string
		var encoded []byte
		if err := rows.Scan(&taskID, &nodeID, &encoded); err != nil {
			return fmt.Errorf("scan forward cleanup desired state: %w", err)
		}
		state, exists := desired[nodeID]
		if !exists {
			continue
		}
		var forward spec.ForwardSpec
		if err := json.Unmarshal(encoded, &forward); err != nil {
			return fmt.Errorf("decode cleanup forward %s for node %s: %w", taskID, nodeID, err)
		}
		state.CleanupTasks = append(state.CleanupTasks, spec.ForwardCleanupSpec{ID: taskID, Forward: forward})
		desired[nodeID] = state.Canonical()
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate forward cleanup desired state: %w", err)
	}
	return nil
}

func (s *Store) ForwardCleanupTaskByID(ctx context.Context, taskID string) (ForwardCleanupTask, error) {
	tasks, err := s.listForwardCleanupTasks(ctx, "", "", taskID)
	if err != nil {
		return ForwardCleanupTask{}, err
	}
	if len(tasks) == 0 {
		return ForwardCleanupTask{}, ErrForwardCleanupNotFound
	}
	return tasks[0], nil
}

func (s *Store) ListForwardCleanupTasks(ctx context.Context, planID, userID string) ([]ForwardCleanupTask, error) {
	return s.listForwardCleanupTasks(ctx, strings.TrimSpace(planID), strings.TrimSpace(userID), "")
}

func (s *Store) listForwardCleanupTasks(ctx context.Context, planID, userID, taskID string) ([]ForwardCleanupTask, error) {
	query := `
SELECT t.id,t.plan_id,t.forward_id,t.user_id,t.line_id,t.mode,t.status,t.listen_address,t.listen_port,t.protocols,
       t.resource_version,t.last_error,t.created_at,t.updated_at,t.completed_at,
       SUM(CASE WHEN n.status='applied' THEN 1 ELSE 0 END),
       SUM(CASE WHEN n.status<>'applied' AND n.status<>'abandoned' THEN 1 ELSE 0 END)
FROM forward_cleanup_tasks t LEFT JOIN forward_cleanup_nodes n ON n.task_id=t.id WHERE 1=1`
	args := make([]any, 0, 3)
	if planID != "" {
		args = append(args, planID)
		query += fmt.Sprintf(" AND t.plan_id=$%d", len(args))
	}
	if userID != "" {
		args = append(args, userID)
		query += fmt.Sprintf(" AND t.user_id=$%d", len(args))
	}
	if taskID != "" {
		args = append(args, taskID)
		query += fmt.Sprintf(" AND t.id=$%d", len(args))
	}
	query += ` GROUP BY t.id ORDER BY t.created_at DESC,t.id`
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list forward cleanup tasks: %w", err)
	}
	defer rows.Close()
	result := make([]ForwardCleanupTask, 0)
	for rows.Next() {
		var task ForwardCleanupTask
		var encodedProtocols []byte
		var port, resourceVersion int64
		if err := rows.Scan(&task.ID, &task.PlanID, &task.ForwardID, &task.UserID, &task.LineID, &task.Mode, &task.Status,
			&task.ListenAddress, &port, &encodedProtocols, &resourceVersion, &task.LastError, &task.CreatedAt, &task.UpdatedAt,
			&task.CompletedAt, &task.AppliedNodes, &task.PendingNodes); err != nil {
			return nil, fmt.Errorf("scan forward cleanup task: %w", err)
		}
		if err := json.Unmarshal(encodedProtocols, &task.Protocols); err != nil {
			return nil, fmt.Errorf("decode forward cleanup protocols: %w", err)
		}
		task.ListenPort = uint16(port)
		task.ResourceVersion = uint64(resourceVersion)
		result = append(result, task)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate forward cleanup tasks: %w", err)
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close forward cleanup tasks: %w", err)
	}
	if len(result) == 0 {
		return result, nil
	}
	ids := make([]string, 0, len(result))
	byID := make(map[string]int, len(result))
	for index := range result {
		ids = append(ids, result[index].ID)
		byID[result[index].ID] = index
		result[index].Nodes = []ForwardCleanupNode{}
	}
	encodedIDs, err := json.Marshal(ids)
	if err != nil {
		return nil, fmt.Errorf("encode cleanup task identities: %w", err)
	}
	nodeRows, err := s.pool.Query(ctx, `
SELECT task_id,node_id,target_generation,status,error_code,error_message,applied_at
FROM forward_cleanup_nodes
WHERE task_id IN (SELECT value FROM json_each($1))
ORDER BY task_id,node_id`, string(encodedIDs))
	if err != nil {
		return nil, fmt.Errorf("list cleanup task nodes: %w", err)
	}
	defer nodeRows.Close()
	for nodeRows.Next() {
		var taskID string
		var node ForwardCleanupNode
		var generation sql.NullInt64
		var applied sql.NullTime
		if err := nodeRows.Scan(&taskID, &node.NodeID, &generation, &node.Status, &node.ErrorCode, &node.ErrorMessage, &applied); err != nil {
			return nil, fmt.Errorf("scan cleanup task node: %w", err)
		}
		if generation.Valid {
			value := uint64(generation.Int64)
			node.TargetGeneration = &value
		}
		if applied.Valid {
			value := applied.Time.UTC()
			node.AppliedAt = &value
		}
		if index, exists := byID[taskID]; exists {
			result[index].Nodes = append(result[index].Nodes, node)
		}
	}
	if err := nodeRows.Err(); err != nil {
		return nil, fmt.Errorf("iterate cleanup task nodes: %w", err)
	}
	return result, nil
}

func (s *Store) ForwardPortReserved(ctx context.Context, address string, port uint16, exceptForwardID string) (bool, error) {
	var reserved bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS(
  SELECT 1 FROM forward_cleanup_tasks
  WHERE listen_address=$1 AND listen_port=$2 AND forward_id<>$3
    AND status IN ('publishing','pending','failed')
)`, address, int(port), exceptForwardID).Scan(&reserved)
	if err != nil {
		return false, fmt.Errorf("check cleanup port reservation: %w", err)
	}
	return reserved, nil
}

func (s *Store) NodeHasPendingForwardCleanup(ctx context.Context, nodeID string) (bool, error) {
	var pending bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS(
  SELECT 1
  FROM forward_cleanup_nodes n
  JOIN forward_cleanup_tasks t ON t.id=n.task_id
  WHERE n.node_id=$1
    AND n.status NOT IN ('applied','abandoned')
    AND t.status IN ('publishing','pending','failed')
)`, nodeID).Scan(&pending)
	if err != nil {
		return false, fmt.Errorf("check node cleanup work: %w", err)
	}
	return pending, nil
}

// AbandonForwardCleanupTask is the explicit Owner escape hatch for a node
// that will never return. It releases Controller-side reservations but keeps
// the task as an auditable terminal record. The caller must present a clear
// residual-rule warning before invoking it.
func (s *Store) AbandonForwardCleanupTask(ctx context.Context, taskID string, now time.Time) (ForwardCleanupTask, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ForwardCleanupTask{}, fmt.Errorf("begin cleanup abandonment: %w", err)
	}
	defer tx.Rollback(ctx)
	var status, forwardID string
	if err := tx.QueryRow(ctx, `SELECT status,forward_id FROM forward_cleanup_tasks WHERE id=$1 FOR UPDATE`, taskID).Scan(&status, &forwardID); errors.Is(err, sql.ErrNoRows) {
		return ForwardCleanupTask{}, ErrForwardCleanupNotFound
	} else if err != nil {
		return ForwardCleanupTask{}, fmt.Errorf("lock cleanup task: %w", err)
	}
	if status != "completed" && status != "abandoned" {
		rows, err := tx.Query(ctx, `
SELECT c.node_id,n.desired_generation
FROM forward_cleanup_nodes c JOIN nodes n ON n.id=c.node_id
WHERE c.task_id=$1
ORDER BY c.node_id`, taskID)
		if err != nil {
			return ForwardCleanupTask{}, fmt.Errorf("read abandoned cleanup targets: %w", err)
		}
		type cleanupTarget struct {
			nodeID     string
			generation int64
		}
		var targets []cleanupTarget
		for rows.Next() {
			var target cleanupTarget
			if err := rows.Scan(&target.nodeID, &target.generation); err != nil {
				rows.Close()
				return ForwardCleanupTask{}, fmt.Errorf("scan abandoned cleanup target: %w", err)
			}
			targets = append(targets, target)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return ForwardCleanupTask{}, fmt.Errorf("iterate abandoned cleanup targets: %w", err)
		}
		if err := rows.Close(); err != nil {
			return ForwardCleanupTask{}, fmt.Errorf("close abandoned cleanup targets: %w", err)
		}
		if _, err := tx.Exec(ctx, `UPDATE forward_cleanup_nodes SET status='abandoned',error_message='owner abandoned cleanup' WHERE task_id=$1 AND status<>'applied'`, taskID); err != nil {
			return ForwardCleanupTask{}, fmt.Errorf("abandon cleanup nodes: %w", err)
		}
		if _, err := tx.Exec(ctx, `UPDATE forward_cleanup_tasks SET status='abandoned',last_error='cleanup abandoned by Owner; residual node rules may remain',updated_at=$2,completed_at=$2 WHERE id=$1`, taskID, now.UTC()); err != nil {
			return ForwardCleanupTask{}, fmt.Errorf("abandon cleanup task: %w", err)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM traffic_class_allocations WHERE owner_kind='forward' AND owner_id=$1`, forwardID); err != nil {
			return ForwardCleanupTask{}, fmt.Errorf("release abandoned cleanup traffic classes: %w", err)
		}
		for _, target := range targets {
			if target.generation == 0 {
				continue
			}
			var encoded []byte
			if err := tx.QueryRow(ctx, `SELECT desired_state FROM node_generations WHERE node_id=$1 AND generation=$2`, target.nodeID, target.generation).Scan(&encoded); err != nil {
				return ForwardCleanupTask{}, fmt.Errorf("read desired state before abandoning cleanup on %s: %w", target.nodeID, err)
			}
			desired, err := spec.DecodeDesiredJSON(encoded)
			if err != nil {
				return ForwardCleanupTask{}, fmt.Errorf("decode desired state before abandoning cleanup on %s: %w", target.nodeID, err)
			}
			kept := make([]spec.ForwardCleanupSpec, 0, len(desired.CleanupTasks))
			removed := false
			for _, cleanup := range desired.CleanupTasks {
				if cleanup.ID == taskID {
					removed = true
					continue
				}
				kept = append(kept, cleanup)
			}
			if !removed {
				continue
			}
			desired.CleanupTasks = kept
			if _, err := s.publishDesiredTx(ctx, tx, target.nodeID, target.generation, desired, nil); err != nil {
				return ForwardCleanupTask{}, fmt.Errorf("publish abandoned cleanup removal on %s: %w", target.nodeID, err)
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return ForwardCleanupTask{}, fmt.Errorf("commit cleanup abandonment: %w", err)
	}
	return s.ForwardCleanupTaskByID(ctx, taskID)
}

func recordForwardCleanupACKTx(ctx context.Context, tx *transaction, record ApplyRecord, desired spec.DesiredState) error {
	if len(desired.CleanupTasks) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(desired.CleanupTasks))
	for _, cleanup := range desired.CleanupTasks {
		if _, exists := seen[cleanup.ID]; exists {
			continue
		}
		seen[cleanup.ID] = struct{}{}
		result, err := tx.Exec(ctx, `
UPDATE forward_cleanup_nodes
SET status=$3,error_code=$4,error_message=$5,applied_at=CASE WHEN $3='applied' THEN $6 ELSE applied_at END
WHERE task_id=$1 AND node_id=$2 AND status<>'abandoned' AND target_generation=$7`,
			cleanup.ID, record.NodeID, record.Status, record.ErrorCode, record.ErrorMessage, record.ObservedAt, int64(record.Generation))
		if err != nil {
			return fmt.Errorf("record cleanup ACK for %s on %s: %w", cleanup.ID, record.NodeID, err)
		}
		if result.RowsAffected() == 0 {
			continue
		}
		if record.Status == "applied" {
			if _, err := tx.Exec(ctx, `
DELETE FROM traffic_class_allocations
WHERE node_id=$1 AND owner_kind='forward'
  AND owner_id=(SELECT forward_id FROM forward_cleanup_tasks WHERE id=$2)`, record.NodeID, cleanup.ID); err != nil {
				return fmt.Errorf("release cleanup traffic class for %s on %s: %w", cleanup.ID, record.NodeID, err)
			}
		}
		// Recompute the aggregate after every ACK. A retryable result from one
		// node must never erase another node's permanent error, regardless of ACK
		// ordering; completion is true only when every target has applied.
		if _, err := tx.Exec(ctx, `
UPDATE forward_cleanup_tasks
SET status=CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM forward_cleanup_nodes n WHERE n.task_id=forward_cleanup_tasks.id AND n.status<>'applied'
      ) THEN 'completed'
      WHEN EXISTS (
        SELECT 1 FROM forward_cleanup_nodes n WHERE n.task_id=forward_cleanup_tasks.id AND n.status='permanent_error'
      ) THEN 'failed'
      ELSE 'pending'
    END,
    last_error=CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM forward_cleanup_nodes n WHERE n.task_id=forward_cleanup_tasks.id AND n.status<>'applied'
      ) THEN ''
      WHEN EXISTS (
        SELECT 1 FROM forward_cleanup_nodes n WHERE n.task_id=forward_cleanup_tasks.id AND n.status='permanent_error'
      ) THEN COALESCE((
        SELECT NULLIF(n.error_message,'') FROM forward_cleanup_nodes n
        WHERE n.task_id=forward_cleanup_tasks.id AND n.status='permanent_error'
        ORDER BY n.node_id LIMIT 1
      ),last_error)
      WHEN EXISTS (
        SELECT 1 FROM forward_cleanup_nodes n WHERE n.task_id=forward_cleanup_tasks.id AND n.status='retryable_error'
      ) THEN COALESCE((
        SELECT NULLIF(n.error_message,'') FROM forward_cleanup_nodes n
        WHERE n.task_id=forward_cleanup_tasks.id AND n.status='retryable_error'
        ORDER BY n.node_id LIMIT 1
      ),last_error)
      ELSE ''
    END,
    updated_at=$2,
    completed_at=CASE WHEN NOT EXISTS (
      SELECT 1 FROM forward_cleanup_nodes n WHERE n.task_id=forward_cleanup_tasks.id AND n.status<>'applied'
    ) THEN $2 ELSE NULL END
WHERE id=$1 AND status<>'abandoned'`, cleanup.ID, record.ObservedAt); err != nil {
			return fmt.Errorf("advance cleanup task %s after ACK: %w", cleanup.ID, err)
		}
	}
	return nil
}
