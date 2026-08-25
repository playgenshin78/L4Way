package management

import (
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"strings"

	"l4way.local/l4way/internal/cluster"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/spec"
)

// nodeConfigurationInput is the small, operator-facing node profile. Fabric
// links deliberately stay outside this form: a link changes two nodes at
// once, so it needs its own explicit workflow instead of being guessed while
// configuring a single node.
type nodeConfigurationInput struct {
	ResourceVersion uint64             `json:"resource_version"`
	Enabled         *bool              `json:"enabled,omitempty"`
	AllowNewWork    *bool              `json:"allow_new_work,omitempty"`
	Roles           []cluster.NodeRole `json:"roles"`
	ListenIPs       []string           `json:"listen_ips"`
	Labels          map[string]string  `json:"labels"`
	FailureDomain   *string            `json:"failure_domain,omitempty"`
	Capacity        *cluster.Capacity  `json:"capacity,omitempty"`
}

func (s *Server) handleUpdateNodeConfiguration(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	var input nodeConfigurationInput
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	nodeID := strings.TrimSpace(request.PathValue("nodeID"))
	if err := spec.ValidateIdentifier("node_id", nodeID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	node, err := s.nodeSummary(request.Context(), nodeID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if node.RevokedAt != nil {
		writeError(writer, http.StatusConflict, "node_revoked", "节点身份已吊销，不能再配置")
		return
	}
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	newPlan := false
	if errors.Is(err, store.ErrClusterPlanNotFound) {
		newPlan = true
		offlineAfterSeconds := uint16(s.config.NodeOfflineAfter.Seconds())
		if offlineAfterSeconds < 10 {
			offlineAfterSeconds = 10
		}
		if offlineAfterSeconds > 600 {
			offlineAfterSeconds = 600
		}
		record.Plan = cluster.Plan{
			SchemaVersion:           cluster.PlanSchemaVersionV1,
			ID:                      s.config.PlanID,
			Revision:                1,
			NodeOfflineAfterSeconds: offlineAfterSeconds,
			Nodes:                   []cluster.Node{},
			BackendPools:            []cluster.BackendPool{},
			Forwards:                []cluster.Forward{},
		}
	} else if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if (!newPlan && input.ResourceVersion != record.Plan.Revision) || (newPlan && input.ResourceVersion != 0) {
		s.writeRepositoryError(writer, iam.ErrConflict)
		return
	}

	plan := record.Plan.Canonical()
	index := -1
	for candidate := range plan.Nodes {
		if plan.Nodes[candidate].ID == nodeID {
			index = candidate
			break
		}
	}
	if index >= 0 {
		current := plan.Nodes[index]
		if input.Enabled == nil && input.AllowNewWork == nil {
			value := current.Enabled
			input.AllowNewWork = &value
		}
		if input.Roles == nil {
			input.Roles = append([]cluster.NodeRole(nil), current.Roles...)
		}
		if input.Labels == nil {
			input.Labels = make(map[string]string, len(current.Labels))
			for key, value := range current.Labels {
				input.Labels[key] = value
			}
		}
		if input.FailureDomain == nil {
			value := current.FailureDomain
			input.FailureDomain = &value
		}
		if input.Capacity == nil {
			value := current.Capacity
			input.Capacity = &value
		}
	}
	if input.ListenIPs == nil {
		if index >= 0 {
			// Omission means preserve, including an intentionally empty list.
			// Only a node being configured for the first time receives the
			// Agent-observed default-route addresses as a convenience default.
			for _, address := range plan.Nodes[index].ListenIPs {
				input.ListenIPs = append(input.ListenIPs, address.String())
			}
		} else {
			for _, observed := range node.ObservedAddresses {
				if observed.DefaultRoute {
					input.ListenIPs = append(input.ListenIPs, observed.Address)
				}
			}
			// Route facts may be unavailable inside unusual containers. Falling
			// back to all Agent-observed addresses still keeps the field
			// selectable rather than requiring the operator to discover it with
			// shell commands.
			if len(input.ListenIPs) == 0 {
				for _, observed := range node.ObservedAddresses {
					input.ListenIPs = append(input.ListenIPs, observed.Address)
				}
			}
		}
	}
	if len(node.ObservedAddresses) != 0 {
		observed := make(map[netip.Addr]struct{}, len(node.ObservedAddresses))
		for _, candidate := range node.ObservedAddresses {
			if address, parseErr := netip.ParseAddr(candidate.Address); parseErr == nil {
				observed[address.Unmap()] = struct{}{}
			}
		}
		existing := make(map[netip.Addr]struct{})
		if index >= 0 {
			for _, address := range plan.Nodes[index].ListenIPs {
				existing[address.Unmap()] = struct{}{}
			}
		}
		for _, value := range input.ListenIPs {
			address, parseErr := netip.ParseAddr(strings.TrimSpace(value))
			if parseErr != nil {
				continue
			}
			address = address.Unmap()
			if _, reported := observed[address]; reported {
				continue
			}
			if _, alreadyConfigured := existing[address]; alreadyConfigured {
				continue
			}
			writeError(writer, http.StatusBadRequest, "node_bind_address_not_observed", fmt.Sprintf(
				"监听地址 %s 不是 Agent 报告的本机 IPv4；NAT 或公网访问地址应在线路的客户端访问地址中填写", address,
			))
			return
		}
	}
	profile, err := nodeProfileFromInput(nodeID, input)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if index >= 0 {
		profile.FabricLinks = append([]cluster.FabricLink(nil), plan.Nodes[index].FabricLinks...)
		if plan.Nodes[index].ProtocolBlocks != nil {
			blocks := *plan.Nodes[index].ProtocolBlocks
			profile.ProtocolBlocks = &blocks
		}
		plan.Nodes[index] = profile
	} else {
		plan.Nodes = append(plan.Nodes, profile)
	}
	if newPlan {
		plan.Revision = 1
	} else {
		plan.Revision = record.MaximumRevision + 1
	}
	session := sessionFromContext(request.Context())
	result, err := s.applyManagementPlan(request, session, plan)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	s.auditSession(request.Context(), request, session, "node.configuration.update", "node", nodeID, "success", map[string]any{
		"enabled": profile.Enabled, "roles": profile.Roles, "listen_ips": profile.ListenIPs,
		"plan_revision": plan.Revision, "rollout_id": result.RolloutID,
	})
	status := http.StatusOK
	syncStatus := "in_sync"
	if result.Scheduled {
		status = http.StatusAccepted
		syncStatus = "syncing"
	}
	writeData(writer, status, map[string]any{
		"node_id": nodeID, "desired_status": "configured", "sync_status": syncStatus, "rollout": rolloutViewFor(result),
	})
}

func nodeProfileFromInput(nodeID string, input nodeConfigurationInput) (cluster.Node, error) {
	if input.Enabled != nil && input.AllowNewWork != nil && *input.Enabled != *input.AllowNewWork {
		return cluster.Node{}, errors.New("enabled 与 allow_new_work 不能互相矛盾")
	}
	if input.Roles == nil {
		input.Roles = []cluster.NodeRole{cluster.RoleIngress, cluster.RoleExit}
	} else if len(input.Roles) == 0 {
		return cluster.Node{}, errors.New("节点至少需要一个角色；普通节点建议同时作为入口和出口")
	}
	if len(input.ListenIPs) > 64 {
		return cluster.Node{}, errors.New("可监听地址不能超过 64 个")
	}
	listenIPs := make([]netip.Addr, 0, len(input.ListenIPs))
	for _, value := range input.ListenIPs {
		address, err := netip.ParseAddr(strings.TrimSpace(value))
		if err != nil || !address.Is4() || address.IsUnspecified() || address.IsLoopback() || address.IsMulticast() {
			return cluster.Node{}, fmt.Errorf("可监听地址 %q 不是可用 IPv4 地址", value)
		}
		listenIPs = append(listenIPs, address.Unmap())
	}
	labels := make(map[string]string, len(input.Labels))
	for key, value := range input.Labels {
		labels[strings.TrimSpace(key)] = strings.TrimSpace(value)
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	if input.AllowNewWork != nil {
		enabled = *input.AllowNewWork
	}
	capacity := cluster.Capacity{MaxForwards: 1000}
	if input.Capacity != nil {
		capacity = *input.Capacity
		if capacity.MaxForwards == 0 {
			capacity.MaxForwards = 1000
		}
	}
	failureDomain := ""
	if input.FailureDomain != nil {
		failureDomain = strings.TrimSpace(*input.FailureDomain)
	}
	if failureDomain == "" {
		// The simple single-site product mode does not ask the operator to
		// understand failure domains. The scheduler's default policy is "any";
		// this internal value merely satisfies the plan's stable node schema.
		failureDomain = "default"
	}
	return cluster.Node{
		ID: nodeID, Enabled: enabled, Roles: append([]cluster.NodeRole(nil), input.Roles...),
		Labels: labels, ListenIPs: listenIPs, FailureDomain: failureDomain, Capacity: capacity,
	}, nil
}
