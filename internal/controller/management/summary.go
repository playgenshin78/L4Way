package management

import (
	"errors"
	"net/http"

	"l4way.local/l4way/internal/cluster"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
)

// handleSummary is the authoritative overview projection. The Web console no
// longer needs to download several full lists merely to derive counts, and a
// Tenant never receives Owner-only node or rollout facts while doing so.
func (s *Server) handleSummary(writer http.ResponseWriter, request *http.Request) {
	session := sessionFromContext(request.Context())
	owner := session.Account.Role == iam.RoleOwner
	tenantID := ""
	if !owner {
		tenantID = session.Account.TenantID
	}

	counts := map[string]int{
		"lines_total": 0, "lines_unhealthy": 0, "forwards_total": 0, "forwards_running": 0, "cleanup_pending": 0, "cleanup_failed": 0,
	}
	planRevision := uint64(0)
	planMutationBlocked := false
	plan, planErr := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if planErr != nil && !errors.Is(planErr, store.ErrClusterPlanNotFound) {
		s.writeRepositoryError(writer, planErr)
		return
	}
	if planErr == nil {
		planRevision = plan.Plan.Revision
		clusterStatus, err := s.repository.ClusterStatus(request.Context(), s.config.PlanID)
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		planMutationBlocked = rolloutBlocksPlanMutation(clusterStatus.LatestRollout)
		for _, forward := range plan.Plan.Forwards {
			if owner || forward.UserID == tenantID {
				counts["forwards_total"]++
				if forward.Lifecycle == "active" {
					counts["forwards_running"]++
				}
			}
		}
	}

	lines, err := s.repository.ListTunnelTemplates(request.Context(), tenantID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	counts["lines_total"] = len(lines)
	// Cleanup reservations from every tenant are needed to calculate real line
	// capacity. Counts below remain role-scoped, and no task identity is returned
	// from this summary projection.
	cleanupTasks, err := s.repository.ListForwardCleanupTasks(request.Context(), s.config.PlanID, "")
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	for _, task := range cleanupTasks {
		if !owner && task.UserID != tenantID {
			continue
		}
		switch task.Status {
		case "publishing", "pending":
			counts["cleanup_pending"]++
		case "failed":
			counts["cleanup_failed"]++
		}
	}
	state := newResourceState("operational")
	state.Reachability = stateUnknown
	attention := make([]map[string]any, 0)
	if counts["cleanup_failed"] != 0 {
		state.SyncStatus = syncError
		state.OperationStatus = operationFailed
		state.block("cleanup_failed")
		attention = append(attention, map[string]any{"code": "cleanup_failed", "count": counts["cleanup_failed"]})
	} else if counts["cleanup_pending"] != 0 {
		state.SyncStatus = syncSyncing
		state.OperationStatus = operationCleaning
		attention = append(attention, map[string]any{"code": "cleanup_pending", "count": counts["cleanup_pending"]})
	}

	nodes, err := s.listAllNodes(request.Context())
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	now := s.config.Now().UTC()
	nodeV12Ready := make(map[string]bool, len(nodes))
	for _, node := range nodes {
		nodeV12Ready[node.ID] = s.nodeReadyForNewWork(node, now)
	}
	planNodes := make(map[string]cluster.Node)
	usedPorts := make(map[string]map[uint16]struct{})
	if planErr == nil {
		for _, node := range plan.Plan.Nodes {
			planNodes[node.ID] = node
		}
		for _, forward := range plan.Plan.Forwards {
			if usedPorts[forward.TunnelID] == nil {
				usedPorts[forward.TunnelID] = make(map[uint16]struct{})
			}
			usedPorts[forward.TunnelID][forward.Listen.Port] = struct{}{}
		}
	}
	for _, line := range lines {
		if !lineAdmissionReady(line, planNodes) || !nodeV12Ready[line.IngressNodeID] || line.ExitNodeID != "" && line.ExitNodeID != line.IngressNodeID && !nodeV12Ready[line.ExitNodeID] {
			counts["lines_unhealthy"]++
		}
	}
	for _, task := range cleanupTasks {
		if task.Status == "completed" || task.Status == "abandoned" {
			continue
		}
		if usedPorts[task.LineID] == nil {
			usedPorts[task.LineID] = make(map[uint16]struct{})
		}
		usedPorts[task.LineID][task.ListenPort] = struct{}{}
	}
	canCreateForward := false
	for _, line := range lines {
		if !line.Enabled || !lineAdmissionReady(line, planNodes) {
			continue
		}
		requiredNodesReady := nodeV12Ready[line.IngressNodeID]
		if line.ExitNodeID != "" && line.ExitNodeID != line.IngressNodeID {
			requiredNodesReady = requiredNodesReady && nodeV12Ready[line.ExitNodeID]
		}
		capacity := uint32(line.PortEnd) - uint32(line.PortStart) + 1
		if requiredNodesReady && uint32(len(usedPorts[line.ID])) < capacity {
			canCreateForward = true
			break
		}
	}
	if planMutationBlocked {
		if state.SyncStatus == syncInSync {
			state.SyncStatus = syncSyncing
			state.OperationStatus = operationSyncing
		}
		state.block("config_syncing")
		attention = append(attention, map[string]any{"code": "config_syncing", "count": 1})
	}

	if owner {
		counts["nodes_total"] = 0
		counts["nodes_revoked"] = 0
		counts["nodes_online"] = 0
		counts["nodes_needing_configuration"] = 0
		counts["nodes_upgrade_required"] = 0
		for _, node := range nodes {
			if node.RevokedAt != nil {
				counts["nodes_revoked"]++
				continue
			}
			counts["nodes_total"]++
			if s.nodeOnline(node, now) {
				counts["nodes_online"]++
			}
			if _, configured := planNodes[node.ID]; !configured {
				counts["nodes_needing_configuration"]++
			}
			if node.AgentVersion != "" && !nodeSupportsCurrentAgent(node) {
				counts["nodes_upgrade_required"]++
			}
			if node.DesiredGeneration != node.AppliedGeneration && state.SyncStatus == syncInSync {
				state.SyncStatus = syncSyncing
				state.OperationStatus = operationSyncing
			}
		}
		switch {
		case counts["nodes_total"] == 0:
			state.NodeStatus = "no_nodes"
			state.block("node_required")
		case counts["nodes_online"] == counts["nodes_total"]:
			state.NodeStatus = "online"
		case counts["nodes_online"] == 0:
			state.NodeStatus = "offline"
		default:
			state.NodeStatus = "mixed"
		}
		if counts["nodes_upgrade_required"] != 0 {
			attention = append(attention, map[string]any{"code": "agent_upgrade_required", "count": counts["nodes_upgrade_required"]})
		}
		counts["tenants_total"], err = s.repository.CountTenants(request.Context())
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		counts["tenants_active"], err = s.repository.CountActiveTenants(request.Context(), now)
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		state.allow("add_node", "create_tenant")
		canCreateLine := false
		for nodeID, node := range planNodes {
			if node.Enabled && hasNodeRole(node, cluster.RoleIngress) && len(node.ListenIPs) != 0 && nodeV12Ready[nodeID] {
				canCreateLine = true
				break
			}
		}
		if canCreateLine {
			state.allow("create_line")
		} else {
			state.block("eligible_ingress_node_required")
		}
		if planMutationBlocked {
			// config_syncing is already recorded above.
		} else if canCreateForward {
			state.allow("create_forward")
		} else if len(lines) == 0 {
			state.block("line_required")
		} else {
			state.block("usable_line_required")
		}
	} else {
		state.NodeStatus = stateNotApplicable
		if planMutationBlocked {
			// config_syncing is already recorded above.
		} else if canCreateForward {
			state.allow("create_forward")
		} else if len(lines) == 0 {
			state.block("line_required")
		} else {
			state.block("usable_line_required")
		}
	}

	payload := map[string]any{
		"role": session.Account.Role, "counts": counts, "attention": attention, "state": state,
	}
	if owner {
		payload["plan_revision"] = planRevision
	}
	writeData(writer, http.StatusOK, payload)
}
