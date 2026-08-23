package management

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"strings"

	"l4way.local/l4way/internal/cluster"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/spec"
)

// fabricConnectionInput intentionally only exposes the safe default: one
// reciprocal WireGuard carrier between two already configured nodes. Direct
// L3 and GRE remain deployment-level choices because they require knowing
// the underlay topology and must never be guessed by the web console.
type fabricConnectionInput struct {
	ResourceVersion            uint64 `json:"resource_version"`
	FirstNodeID                string `json:"first_node_id"`
	SecondNodeID               string `json:"second_node_id"`
	FirstEndpoint              string `json:"first_endpoint"`
	SecondEndpoint             string `json:"second_endpoint"`
	FirstListenPort            uint16 `json:"first_listen_port"`
	SecondListenPort           uint16 `json:"second_listen_port"`
	LinkCIDR                   string `json:"link_cidr"`
	MTU                        uint16 `json:"mtu"`
	PersistentKeepaliveSeconds uint16 `json:"persistent_keepalive_seconds"`
}

type fabricConnectionView struct {
	ID                         string               `json:"id"`
	FirstNodeID                string               `json:"first_node_id"`
	SecondNodeID               string               `json:"second_node_id"`
	Transport                  spec.FabricTransport `json:"transport"`
	LinkCIDR                   string               `json:"link_cidr"`
	MTU                        uint16               `json:"mtu"`
	PersistentKeepaliveSeconds uint16               `json:"persistent_keepalive_seconds"`
	Managed                    bool                 `json:"managed"`
	ResourceVersion            uint64               `json:"resource_version"`
}

func (s *Server) handleListFabricConnections(writer http.ResponseWriter, request *http.Request) {
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if errors.Is(err, store.ErrClusterPlanNotFound) {
		writeData(writer, http.StatusOK, map[string]any{"items": []fabricConnectionView{}})
		return
	}
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	connections := fabricConnections(record.Plan.Canonical())
	writeData(writer, http.StatusOK, map[string]any{"items": connections})
}

func (s *Server) handleCreateFabricConnection(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	var input fabricConnectionInput
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if errors.Is(err, store.ErrClusterPlanNotFound) {
		writeError(writer, http.StatusConflict, "cluster_plan_not_configured", "请先让两台节点完成安装和配置")
		return
	}
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if input.ResourceVersion == 0 || input.ResourceVersion != record.Plan.Revision {
		s.writeRepositoryError(writer, iam.ErrConflict)
		return
	}

	plan := record.Plan.Canonical()
	firstIndex, secondIndex := fabricNodeIndexes(plan, input.FirstNodeID, input.SecondNodeID)
	if firstIndex < 0 || secondIndex < 0 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "请选择两台已完成配置的不同节点")
		return
	}
	first := plan.Nodes[firstIndex]
	second := plan.Nodes[secondIndex]
	if !first.Enabled || !second.Enabled {
		writeError(writer, http.StatusConflict, "node_not_enabled", "两个节点都必须处于启用状态")
		return
	}
	firstSummary, err := s.nodeSummary(request.Context(), first.ID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	secondSummary, err := s.nodeSummary(request.Context(), second.ID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	now := s.config.Now().UTC()
	if !s.nodeOnline(firstSummary, now) || !s.nodeOnline(secondSummary, now) {
		writeError(writer, http.StatusConflict, "node_not_online", "两个节点都必须在线，才能交换 WireGuard 公钥并建立连接")
		return
	}
	if !nodeHasCapability(firstSummary, "fabric.wireguard", 1) || !nodeHasCapability(secondSummary, "fabric.wireguard", 1) {
		writeError(writer, http.StatusConflict, "node_fabric_not_supported", "节点没有启用加密节点连接能力；请使用新的节点安装命令重新安装或升级")
		return
	}
	if fabricConnectionExists(plan, first.ID, second.ID) {
		writeError(writer, http.StatusConflict, "fabric_connection_exists", "这两台节点已经建立连接")
		return
	}

	linkCIDR, firstAddress, secondAddress, err := parseFabricCIDR(input.LinkCIDR)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if fabricCIDROverlaps(plan, linkCIDR) {
		writeError(writer, http.StatusBadRequest, "invalid_request", "连接私网地址与已有节点连接重叠")
		return
	}
	firstEndpoint, err := parseWireGuardEndpoint(input.FirstEndpoint)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", "第一台节点的公网端点无效："+err.Error())
		return
	}
	secondEndpoint, err := parseWireGuardEndpoint(input.SecondEndpoint)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", "第二台节点的公网端点无效："+err.Error())
		return
	}
	if input.FirstListenPort == 0 || input.SecondListenPort == 0 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "WireGuard 监听端口必须是 1–65535")
		return
	}
	mtu := input.MTU
	if mtu == 0 {
		mtu = 1420
	}
	if mtu < 1280 || mtu > 9000 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "MTU 必须是 1280–9000")
		return
	}
	keepalive := input.PersistentKeepaliveSeconds
	if keepalive == 0 {
		keepalive = 25
	}
	if keepalive > 3600 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "保活间隔不能超过 3600 秒")
		return
	}
	firstLinkID, err := iam.NewID("fabric")
	if err != nil {
		s.internalError(writer, "generate fabric connection ID", err)
		return
	}
	secondLinkID, err := iam.NewID("fabric")
	if err != nil {
		s.internalError(writer, "generate reciprocal fabric connection ID", err)
		return
	}
	firstLink := cluster.FabricLink{
		ID: firstLinkID, PeerNodeID: second.ID, Transport: spec.FabricWireGuard,
		Interface: nextFabricInterface(first.FabricLinks), LocalAddress: netip.PrefixFrom(firstAddress, linkCIDR.Bits()), PeerAddress: secondAddress,
		MTU: mtu, RoutingID: nextFabricRoutingID(first.FabricLinks),
		WireGuard: &cluster.WireGuardLink{Endpoint: secondEndpoint, ListenPort: input.FirstListenPort, PersistentKeepaliveSeconds: keepalive}, ResourceVersion: 1,
	}
	secondLink := cluster.FabricLink{
		ID: secondLinkID, PeerNodeID: first.ID, Transport: spec.FabricWireGuard,
		Interface: nextFabricInterface(second.FabricLinks), LocalAddress: netip.PrefixFrom(secondAddress, linkCIDR.Bits()), PeerAddress: firstAddress,
		MTU: mtu, RoutingID: nextFabricRoutingID(second.FabricLinks),
		WireGuard: &cluster.WireGuardLink{Endpoint: firstEndpoint, ListenPort: input.SecondListenPort, PersistentKeepaliveSeconds: keepalive}, ResourceVersion: 1,
	}
	plan.Nodes[firstIndex].FabricLinks = append(plan.Nodes[firstIndex].FabricLinks, firstLink)
	plan.Nodes[secondIndex].FabricLinks = append(plan.Nodes[secondIndex].FabricLinks, secondLink)
	plan.Revision = record.MaximumRevision + 1
	session := sessionFromContext(request.Context())
	result, err := s.applyManagementPlan(request, session, plan)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	s.auditSession(request.Context(), request, session, "fabric.connection.create", "fabric_connection", firstLinkID, "success", map[string]any{
		"first_node_id": first.ID, "second_node_id": second.ID, "link_cidr": linkCIDR.Masked().String(),
		"plan_revision": plan.Revision, "rollout_id": result.RolloutID,
	})
	writeData(writer, http.StatusCreated, fabricConnectionViewFor(first.ID, firstLink, secondLink, plan.Revision))
}

func (s *Server) handleDeleteFabricConnection(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	connectionID := strings.TrimSpace(request.PathValue("connectionID"))
	if err := spec.ValidateIdentifier("connection_id", connectionID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	expectedVersion, err := parseResourceVersion(request)
	if err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if expectedVersion != record.Plan.Revision {
		s.writeRepositoryError(writer, iam.ErrConflict)
		return
	}
	plan := record.Plan.Canonical()
	firstNodeID, secondNodeID, found := fabricConnectionNodes(plan, connectionID)
	if !found {
		writeError(writer, http.StatusNotFound, "not_found", "节点连接不存在")
		return
	}
	if templates, err := s.repository.ListTunnelTemplates(request.Context(), ""); err != nil {
		s.writeRepositoryError(writer, err)
		return
	} else {
		for _, template := range templates {
			if template.PathMode == spec.PathViaExit && sameNodePair(template.IngressNodeID, template.ExitNodeID, firstNodeID, secondNodeID) {
				writeError(writer, http.StatusConflict, "fabric_connection_in_use", "仍有中转线路使用这条节点连接；请先删除或改为其他路径")
				return
			}
		}
	}
	for index := range plan.Nodes {
		links := plan.Nodes[index].FabricLinks[:0]
		for _, link := range plan.Nodes[index].FabricLinks {
			if sameNodePair(plan.Nodes[index].ID, link.PeerNodeID, firstNodeID, secondNodeID) {
				continue
			}
			links = append(links, link)
		}
		plan.Nodes[index].FabricLinks = links
	}
	plan.Revision = record.MaximumRevision + 1
	session := sessionFromContext(request.Context())
	result, err := s.applyManagementPlan(request, session, plan)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	s.auditSession(request.Context(), request, session, "fabric.connection.delete", "fabric_connection", connectionID, "success", map[string]any{
		"first_node_id": firstNodeID, "second_node_id": secondNodeID, "plan_revision": plan.Revision, "rollout_id": result.RolloutID,
	})
	writer.WriteHeader(http.StatusNoContent)
}

func fabricConnections(plan cluster.Plan) []fabricConnectionView {
	items := make([]fabricConnectionView, 0)
	for _, node := range plan.Nodes {
		for _, link := range node.FabricLinks {
			if node.ID >= link.PeerNodeID {
				continue
			}
			peer, reciprocal, found := fabricReciprocalLink(plan, node.ID, link)
			if !found || reciprocal.PeerNodeID != node.ID {
				continue
			}
			items = append(items, fabricConnectionViewFor(node.ID, link, reciprocal, plan.Revision))
			_ = peer
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].FirstNodeID != items[j].FirstNodeID {
			return items[i].FirstNodeID < items[j].FirstNodeID
		}
		return items[i].SecondNodeID < items[j].SecondNodeID
	})
	return items
}

func fabricConnectionViewFor(firstNodeID string, first, second cluster.FabricLink, resourceVersion uint64) fabricConnectionView {
	keepalive := uint16(0)
	if first.WireGuard != nil {
		keepalive = first.WireGuard.PersistentKeepaliveSeconds
	}
	return fabricConnectionView{
		ID: first.ID, FirstNodeID: firstNodeID, SecondNodeID: first.PeerNodeID, Transport: first.Transport,
		LinkCIDR: first.LocalAddress.Masked().String(), MTU: first.MTU, PersistentKeepaliveSeconds: keepalive,
		Managed:         first.Transport == spec.FabricWireGuard && first.WireGuard != nil && second.WireGuard != nil,
		ResourceVersion: resourceVersion,
	}
}

func fabricReciprocalLink(plan cluster.Plan, firstNodeID string, first cluster.FabricLink) (cluster.Node, cluster.FabricLink, bool) {
	for _, node := range plan.Nodes {
		if node.ID != first.PeerNodeID {
			continue
		}
		for _, candidate := range node.FabricLinks {
			if candidate.PeerNodeID == firstNodeID && candidate.Transport == first.Transport {
				return node, candidate, true
			}
		}
	}
	return cluster.Node{}, cluster.FabricLink{}, false
}

func fabricNodeIndexes(plan cluster.Plan, firstNodeID, secondNodeID string) (int, int) {
	firstNodeID = strings.TrimSpace(firstNodeID)
	secondNodeID = strings.TrimSpace(secondNodeID)
	if firstNodeID == "" || secondNodeID == "" || firstNodeID == secondNodeID {
		return -1, -1
	}
	first, second := -1, -1
	for index := range plan.Nodes {
		switch plan.Nodes[index].ID {
		case firstNodeID:
			first = index
		case secondNodeID:
			second = index
		}
	}
	return first, second
}

func fabricConnectionExists(plan cluster.Plan, firstNodeID, secondNodeID string) bool {
	for _, node := range plan.Nodes {
		if node.ID != firstNodeID {
			continue
		}
		for _, link := range node.FabricLinks {
			if link.PeerNodeID == secondNodeID {
				return true
			}
		}
	}
	return false
}

func fabricConnectionNodes(plan cluster.Plan, connectionID string) (string, string, bool) {
	for _, node := range plan.Nodes {
		for _, link := range node.FabricLinks {
			if link.ID == connectionID {
				return node.ID, link.PeerNodeID, true
			}
		}
	}
	return "", "", false
}

func parseFabricCIDR(value string) (netip.Prefix, netip.Addr, netip.Addr, error) {
	prefix, err := netip.ParsePrefix(strings.TrimSpace(value))
	if err != nil || !prefix.Addr().Is4() || prefix.Bits() != 31 {
		return netip.Prefix{}, netip.Addr{}, netip.Addr{}, errors.New("连接私网必须是可用 IPv4 /31，例如 10.250.0.0/31")
	}
	prefix = prefix.Masked()
	first := prefix.Addr().Unmap()
	second := first.Next()
	if !second.IsValid() || !prefix.Contains(second) {
		return netip.Prefix{}, netip.Addr{}, netip.Addr{}, errors.New("连接私网必须包含两个可用 IPv4 地址")
	}
	return prefix, first, second, nil
}

func fabricCIDROverlaps(plan cluster.Plan, prefix netip.Prefix) bool {
	for _, node := range plan.Nodes {
		for _, link := range node.FabricLinks {
			existing := link.LocalAddress.Masked()
			if existing.IsValid() && existing.Addr().Is4() && (existing.Contains(prefix.Addr()) || prefix.Contains(existing.Addr())) {
				return true
			}
		}
	}
	return false
}

func parseWireGuardEndpoint(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" || strings.ContainsAny(value, "\r\n\t \x00") {
		return "", errors.New("请输入 IPv4:端口")
	}
	host, rawPort, err := net.SplitHostPort(value)
	if err != nil || host == "" {
		return "", errors.New("格式应为 IPv4:端口")
	}
	address, err := netip.ParseAddr(host)
	if err != nil || !address.Is4() || address.IsUnspecified() || address.IsMulticast() {
		return "", errors.New("主机必须是可用 IPv4 地址")
	}
	port, err := strconv.ParseUint(rawPort, 10, 16)
	if err != nil || port == 0 {
		return "", errors.New("端口必须是 1–65535")
	}
	return net.JoinHostPort(address.Unmap().String(), strconv.FormatUint(port, 10)), nil
}

func nextFabricInterface(links []cluster.FabricLink) string {
	used := make(map[string]struct{}, len(links))
	for _, link := range links {
		used[link.Interface] = struct{}{}
	}
	for index := 0; index < 1000; index++ {
		candidate := fmt.Sprintf("l4waywg%d", index)
		if _, exists := used[candidate]; !exists {
			return candidate
		}
	}
	return "l4waywg999"
}

func nextFabricRoutingID(links []cluster.FabricLink) uint16 {
	used := make(map[uint16]struct{}, len(links))
	for _, link := range links {
		used[link.RoutingID] = struct{}{}
	}
	for candidate := uint16(100); candidate < 65535; candidate++ {
		if _, exists := used[candidate]; !exists {
			return candidate
		}
	}
	return 0
}

func sameNodePair(firstA, firstB, secondA, secondB string) bool {
	return firstA == secondA && firstB == secondB || firstA == secondB && firstB == secondA
}
