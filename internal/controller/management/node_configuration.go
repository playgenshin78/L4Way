package management

import (
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"sort"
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
	Enabled         bool               `json:"enabled"`
	Roles           []cluster.NodeRole `json:"roles"`
	ListenIPs       []string           `json:"listen_ips"`
	Labels          map[string]string  `json:"labels"`
	FailureDomain   string             `json:"failure_domain"`
	Capacity        cluster.Capacity   `json:"capacity"`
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
	if !s.nodeOnline(node, s.config.Now().UTC()) {
		writeError(writer, http.StatusConflict, "node_not_online", "节点尚未在线；请先完成安装并等待节点出现在列表中")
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

	profile, err := nodeProfileFromInput(nodeID, input)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	plan := record.Plan.Canonical()
	index := -1
	for candidate := range plan.Nodes {
		if plan.Nodes[candidate].ID == nodeID {
			index = candidate
			profile.FabricLinks = append([]cluster.FabricLink(nil), plan.Nodes[candidate].FabricLinks...)
			if plan.Nodes[candidate].ProtocolBlocks != nil {
				blocks := *plan.Nodes[candidate].ProtocolBlocks
				profile.ProtocolBlocks = &blocks
			}
			break
		}
	}
	if index >= 0 {
		usedByLine, lookupErr := s.nodeUsedByTunnel(request.Context(), nodeID)
		if lookupErr != nil {
			s.writeRepositoryError(writer, lookupErr)
			return
		}
		if (usedByLine || nodeUsedByForward(plan, nodeID)) && nodeOperationalProfileChanged(plan.Nodes[index], profile) {
			writeError(writer, http.StatusConflict, "node_in_use", "节点已经被线路或转发使用；请先迁移或删除相关配置后再修改角色、地址、容量或故障域")
			return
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
	writer.WriteHeader(http.StatusNoContent)
}

func nodeProfileFromInput(nodeID string, input nodeConfigurationInput) (cluster.Node, error) {
	if len(input.Roles) == 0 {
		return cluster.Node{}, errors.New("至少选择一个节点角色")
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
	return cluster.Node{
		ID: nodeID, Enabled: input.Enabled, Roles: append([]cluster.NodeRole(nil), input.Roles...),
		Labels: labels, ListenIPs: listenIPs, FailureDomain: strings.TrimSpace(input.FailureDomain), Capacity: input.Capacity,
	}, nil
}

func nodeOperationalProfileChanged(first, second cluster.Node) bool {
	if first.Enabled != second.Enabled || first.FailureDomain != second.FailureDomain || first.Capacity != second.Capacity {
		return true
	}
	if !sameNodeRoles(first.Roles, second.Roles) || !sameListenIPs(first.ListenIPs, second.ListenIPs) {
		return true
	}
	return false
}

func sameNodeRoles(first, second []cluster.NodeRole) bool {
	if len(first) != len(second) {
		return false
	}
	left := append([]cluster.NodeRole(nil), first...)
	right := append([]cluster.NodeRole(nil), second...)
	sort.Slice(left, func(i, j int) bool { return left[i] < left[j] })
	sort.Slice(right, func(i, j int) bool { return right[i] < right[j] })
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

func sameListenIPs(first, second []netip.Addr) bool {
	if len(first) != len(second) {
		return false
	}
	left := append([]netip.Addr(nil), first...)
	right := append([]netip.Addr(nil), second...)
	sort.Slice(left, func(i, j int) bool { return left[i].Less(left[j]) })
	sort.Slice(right, func(i, j int) bool { return right[i].Less(right[j]) })
	for index := range left {
		if left[index].Unmap() != right[index].Unmap() {
			return false
		}
	}
	return true
}
