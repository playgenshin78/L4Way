package management

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"l4way.local/l4way/internal/cluster"
	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/securechannel"
	"l4way.local/l4way/internal/spec"
)

type nodeView struct {
	store.NodeSummary
	Online                bool                      `json:"online"`
	Status                string                    `json:"status"`
	Labels                []string                  `json:"labels"`
	ListenIPs             []string                  `json:"listen_ips"`
	LineBindAddresses     []string                  `json:"line_bind_addresses"`
	ForwardsCount         uint32                    `json:"forwards_count"`
	LinesCount            uint32                    `json:"lines_count"`
	ProtocolBlocks        *spec.ProtocolBlockPolicy `json:"protocol_blocks,omitempty"`
	AppliedProtocolBlocks *spec.ProtocolBlockPolicy `json:"applied_protocol_blocks,omitempty"`
	ProtocolBlocksSync    string                    `json:"protocol_blocks_sync"`
	ResourceVersion       uint64                    `json:"resource_version"`
	Configured            bool                      `json:"configured"`
	Enabled               bool                      `json:"enabled"`
	AllowNewWork          bool                      `json:"allow_new_work"`
	Roles                 []cluster.NodeRole        `json:"roles"`
	FailureDomain         string                    `json:"failure_domain,omitempty"`
	Capacity              cluster.Capacity          `json:"capacity"`
	SchemaCompatible      bool                      `json:"schema_compatible"`
	CleanupCapable        bool                      `json:"cleanup_capable"`
	ResourceState
}

func (s *Server) handleListNodes(writer http.ResponseWriter, request *http.Request) {
	session := sessionFromContext(request.Context())
	if session.Account.Role != iam.RoleOwner {
		writeError(writer, http.StatusForbidden, "forbidden", "节点由管理员管理")
		return
	}
	limit, offset := pagination(request)
	nodes, err := s.listAllNodes(request.Context())
	if err != nil {
		s.internalError(writer, "list nodes", err)
		return
	}
	now := s.config.Now().UTC()
	lineTemplates, err := s.repository.ListTunnelTemplates(request.Context(), "")
	if err != nil {
		s.internalError(writer, "list node line dependencies", err)
		return
	}
	lineUse := make(map[string]uint32)
	lineBindAddresses := make(map[string]map[string]struct{})
	for _, line := range lineTemplates {
		lineUse[line.IngressNodeID]++
		if lineBindAddresses[line.IngressNodeID] == nil {
			lineBindAddresses[line.IngressNodeID] = make(map[string]struct{})
		}
		lineBindAddresses[line.IngressNodeID][line.ListenAddress.String()] = struct{}{}
		if line.ExitNodeID != "" && line.ExitNodeID != line.IngressNodeID {
			lineUse[line.ExitNodeID]++
		}
	}
	planRecord, planErr := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	planRevision := uint64(0)
	labels := make(map[string][]string)
	listenIPs := make(map[string]map[string]bool)
	forwardCounts := make(map[string]uint32)
	protocolBlocks := make(map[string]*spec.ProtocolBlockPolicy)
	profiles := make(map[string]cluster.Node)
	planMutationBlocked := false
	if planErr == nil {
		planRevision = planRecord.Plan.Revision
		for _, planNode := range planRecord.Plan.Nodes {
			profiles[planNode.ID] = planNode
			values := make([]string, 0, len(planNode.Labels))
			for key, value := range planNode.Labels {
				values = append(values, key+"="+value)
			}
			sort.Strings(values)
			labels[planNode.ID] = values
			if listenIPs[planNode.ID] == nil {
				listenIPs[planNode.ID] = make(map[string]bool)
			}
			for _, address := range planNode.ListenIPs {
				listenIPs[planNode.ID][address.String()] = true
			}
			if session.Account.Role == iam.RoleOwner && planNode.ProtocolBlocks != nil && planNode.ProtocolBlocks.Any() {
				policy := *planNode.ProtocolBlocks
				protocolBlocks[planNode.ID] = &policy
			}
		}
		clusterStatus, err := s.repository.ClusterStatus(request.Context(), s.config.PlanID)
		if err != nil {
			s.internalError(writer, "read authoritative node placements", err)
			return
		}
		planMutationBlocked = rolloutBlocksPlanMutation(clusterStatus.LatestRollout)
		for _, placement := range clusterStatus.Placements {
			forwardCounts[placement.IngressID]++
			if placement.ExitID != "" && placement.ExitID != placement.IngressID {
				forwardCounts[placement.ExitID]++
			}
		}
	}
	items := make([]nodeView, 0, len(nodes))
	for _, node := range nodes {
		profile, configured := profiles[node.ID]
		view := nodeView{
			NodeSummary: node, Status: "pending", Labels: labels[node.ID],
			ForwardsCount: forwardCounts[node.ID], LinesCount: lineUse[node.ID], ProtocolBlocks: protocolBlocks[node.ID], ResourceVersion: planRevision,
			Configured: configured, Roles: append([]cluster.NodeRole(nil), profile.Roles...),
			Enabled: profile.Enabled, AllowNewWork: profile.Enabled, Capacity: profile.Capacity,
			ProtocolBlocksSync: syncInSync, ResourceState: newResourceState("needs_configuration"),
		}
		view.Reachability = stateNotApplicable
		if profile.FailureDomain != "" && profile.FailureDomain != "default" {
			view.FailureDomain = profile.FailureDomain
		}
		view.CleanupCapable = nodeHasCapability(node, "nft.force-delete", 1)
		for _, version := range node.SupportedSchemas {
			view.SchemaCompatible = view.SchemaCompatible || version == spec.CurrentSchemaVersion
		}
		upgradeRequired := node.AgentVersion != "" && (!view.CleanupCapable || !view.SchemaCompatible)
		if !configured {
			view.DesiredStatus = "needs_configuration"
		} else if hasNodeRole(profile, cluster.RoleIngress) && len(profile.ListenIPs) == 0 {
			view.DesiredStatus = "needs_bind_address"
			view.block("node_bind_address_required")
		} else if profile.Enabled {
			view.DesiredStatus = "accepting_new_work"
		} else {
			view.DesiredStatus = "existing_work_only"
		}
		if node.DesiredGeneration != node.AppliedGeneration {
			view.SyncStatus = syncSyncing
			view.OperationStatus = operationSyncing
			view.block("node_not_synced")
		}
		cleanupPending, err := s.repository.NodeHasPendingForwardCleanup(request.Context(), node.ID)
		if err != nil {
			s.internalError(writer, "read node cleanup state", err)
			return
		}
		if cleanupPending {
			view.OperationStatus = operationCleaning
			view.block("forward_cleanup_pending")
		}
		if upgradeRequired {
			view.OperationStatus = operationUpgradeRequired
			view.block("agent_upgrade_required")
		}
		if applied, exists, err := s.repository.AppliedDesiredState(request.Context(), node.ID); err != nil {
			s.internalError(writer, "read node applied policy", err)
			return
		} else if exists && applied.ProtocolBlocks != nil && applied.ProtocolBlocks.Any() {
			policy := *applied.ProtocolBlocks
			view.AppliedProtocolBlocks = &policy
		}
		if !sameProtocolBlockPolicy(view.ProtocolBlocks, view.AppliedProtocolBlocks) {
			view.ProtocolBlocksSync = syncSyncing
		}
		if view.Labels == nil {
			view.Labels = []string{}
		}
		if view.Roles == nil {
			view.Roles = []cluster.NodeRole{}
		}
		for address := range listenIPs[node.ID] {
			view.ListenIPs = append(view.ListenIPs, address)
		}
		sort.Strings(view.ListenIPs)
		view.ListenIPs = uniqueStrings(view.ListenIPs)
		for address := range lineBindAddresses[node.ID] {
			view.LineBindAddresses = append(view.LineBindAddresses, address)
		}
		sort.Strings(view.LineBindAddresses)
		if view.LineBindAddresses == nil {
			view.LineBindAddresses = []string{}
		}
		switch {
		case node.RevokedAt != nil:
			view.Status = "revoked"
			view.NodeStatus = "revoked"
			view.OperationStatus = operationRevoked
		case s.nodeOnline(node, now):
			view.Online = true
			view.NodeStatus = "online"
			if view.Configured {
				view.Status = "online"
			} else {
				view.Status = "needs_configuration"
			}
		case node.LastSeenAt != nil:
			view.Status = "offline"
			view.NodeStatus = "offline"
		default:
			view.NodeStatus = "pending"
		}
		if node.RevokedAt == nil {
			view.allow("configure")
			// Protocol policy is durable desired state. A compatible Agent does not
			// have to be online while the Owner edits it; the policy is applied
			// atomically when that Agent reconnects.
			if configured && nodeSupportsCurrentAgent(node) {
				view.allow("edit_protocol_policy")
			}
			if view.Online && node.DesiredGeneration == node.AppliedGeneration && nodeHasCapability(node, "agent.maintenance.signed-release", 1) {
				view.allow("upgrade")
			}
			if view.ForwardsCount == 0 && lineUse[node.ID] == 0 && !cleanupPending && node.AgentVersion != "" && node.DesiredGeneration == node.AppliedGeneration {
				view.allow("revoke")
				if view.Online {
					view.allow("uninstall")
				}
			}
		}
		if view.ForwardsCount != 0 {
			view.block("node_has_forwards")
		}
		if lineUse[node.ID] != 0 {
			view.block("node_has_lines")
		}
		if node.RevokedAt == nil && !view.Online && node.LastSeenAt != nil {
			view.block("node_offline")
		}
		if node.AgentVersion == "" && node.RevokedAt == nil {
			view.allow("install", "delete")
		}
		if planMutationBlocked {
			view.disallow("configure", "edit_protocol_policy", "upgrade", "uninstall", "revoke")
			view.block("config_syncing")
		}
		items = append(items, view)
	}
	start := offset
	if start > len(items) {
		start = len(items)
	}
	end := start + limit
	if end > len(items) {
		end = len(items)
	}
	writeData(writer, http.StatusOK, map[string]any{"items": items[start:end], "limit": limit, "offset": offset, "total": len(items)})
}

func (s *Server) handleUpdateNodeProtocolBlocks(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.Lock()
	defer s.planMutationMu.Unlock()

	var input struct {
		ResourceVersion uint64                   `json:"resource_version"`
		ProtocolBlocks  spec.ProtocolBlockPolicy `json:"protocol_blocks"`
	}
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if input.ResourceVersion == 0 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "resource_version is required")
		return
	}
	nodeID := request.PathValue("nodeID")
	if err := spec.ValidateIdentifier("node_id", nodeID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	record, err := s.repository.ActiveClusterPlan(request.Context(), s.config.PlanID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if input.ResourceVersion != record.Plan.Revision {
		s.writeRepositoryError(writer, iam.ErrConflict)
		return
	}
	plan := record.Plan.Canonical()
	nodeIndex := -1
	for index := range plan.Nodes {
		if plan.Nodes[index].ID == nodeID {
			nodeIndex = index
			break
		}
	}
	if nodeIndex < 0 {
		writeError(writer, http.StatusConflict, "node_not_configured", "节点尚未加入转发配置，连接并完成初始化后才能设置协议拦截")
		return
	}
	current := spec.ProtocolBlockPolicy{}
	if plan.Nodes[nodeIndex].ProtocolBlocks != nil {
		current = *plan.Nodes[nodeIndex].ProtocolBlocks
	}
	if current == input.ProtocolBlocks {
		node, err := s.nodeSummary(request.Context(), nodeID)
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		appliedPolicy, err := s.appliedProtocolBlockPolicy(request.Context(), nodeID)
		if err != nil {
			s.writeRepositoryError(writer, err)
			return
		}
		syncStatus := "syncing"
		if node.DesiredGeneration == node.AppliedGeneration && sameProtocolBlockPolicy(plan.Nodes[nodeIndex].ProtocolBlocks, &appliedPolicy) {
			syncStatus = "in_sync"
		}
		writeData(writer, http.StatusOK, map[string]any{"desired": current, "applied": appliedPolicy, "sync_status": syncStatus})
		return
	}
	node, err := s.nodeSummary(request.Context(), nodeID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if !nodeSupportsCurrentAgent(node) {
		writeError(writer, http.StatusConflict, "agent_upgrade_required", "节点 Agent 版本过旧；请先升级 Agent 再修改协议策略")
		return
	}
	appliedPolicy, err := s.appliedProtocolBlockPolicy(request.Context(), nodeID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if input.ProtocolBlocks.Any() {
		policy := input.ProtocolBlocks
		plan.Nodes[nodeIndex].ProtocolBlocks = &policy
	} else {
		plan.Nodes[nodeIndex].ProtocolBlocks = nil
	}
	plan.Revision = record.MaximumRevision + 1
	session := sessionFromContext(request.Context())
	result, err := s.applyManagementPlan(request, session, plan)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	s.auditSession(request.Context(), request, session, "node.protocol_blocks.update", "node", nodeID, "success", map[string]any{
		"protocol_blocks": input.ProtocolBlocks, "plan_revision": plan.Revision, "rollout_id": result.RolloutID,
	})
	writeData(writer, http.StatusAccepted, map[string]any{
		"desired": input.ProtocolBlocks, "applied": appliedPolicy, "sync_status": "syncing", "rollout": rolloutViewFor(result),
	})
}

func (s *Server) appliedProtocolBlockPolicy(ctx context.Context, nodeID string) (spec.ProtocolBlockPolicy, error) {
	applied, exists, err := s.repository.AppliedDesiredState(ctx, nodeID)
	if err != nil {
		return spec.ProtocolBlockPolicy{}, err
	}
	if exists && applied.ProtocolBlocks != nil {
		return *applied.ProtocolBlocks, nil
	}
	return spec.ProtocolBlockPolicy{}, nil
}

func sameProtocolBlockPolicy(first, second *spec.ProtocolBlockPolicy) bool {
	left, right := spec.ProtocolBlockPolicy{}, spec.ProtocolBlockPolicy{}
	if first != nil {
		left = *first
	}
	if second != nil {
		right = *second
	}
	return left == right
}

func (s *Server) nodeOnline(node store.NodeSummary, now time.Time) bool {
	if node.RevokedAt != nil || node.LastSeenAt == nil {
		return false
	}
	age := now.Sub(node.LastSeenAt.UTC())
	return age >= -5*time.Minute && age <= s.config.NodeOfflineAfter
}

func nodeSupportsCurrentAgent(node store.NodeSummary) bool {
	if node.AgentVersion == "" || !nodeHasCapability(node, "nft.force-delete", 1) {
		return false
	}
	for _, version := range node.SupportedSchemas {
		if version == spec.CurrentSchemaVersion {
			return true
		}
	}
	return false
}

func (s *Server) nodeReadyForNewWork(node store.NodeSummary, now time.Time) bool {
	return s.nodeOnline(node, now) && nodeSupportsCurrentAgent(node)
}

func (s *Server) handleNodeInstallCommand(writer http.ResponseWriter, request *http.Request) {
	var input struct {
		NodeID     string `json:"node_id"`
		TTLSeconds uint32 `json:"ttl_seconds,omitempty"`
	}
	if err := decodeJSON(writer, request, &input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := spec.ValidateIdentifier("node_id", input.NodeID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if input.TTLSeconds == 0 {
		input.TTLSeconds = 900
	}
	if input.TTLSeconds < 60 || input.TTLSeconds > 86_400 {
		writeError(writer, http.StatusBadRequest, "invalid_request", "ttl_seconds must be between 60 and 86400")
		return
	}
	/*
	 * 地址取自数据库而不是启动参数：面板上刚改完的地址必须立刻反映到
	 * 下一条安装命令里，否则用户会拿到一条指向旧地址的命令，
	 * 而那台新节点要等到连不上才暴露问题。
	 */
	settings, err := s.currentSettings(request.Context())
	if err != nil {
		s.internalError(writer, "read system settings", err)
		return
	}
	if !settings.Configured() {
		writeError(writer, http.StatusConflict, "node_install_not_configured", "请先在系统设置里填写节点接入 IP 和端口")
		return
	}
	controllerPublicKey, err := securechannel.ParsePublicKey(s.config.ControllerPublicKey)
	if err != nil {
		s.internalError(writer, "read Controller bootstrap identity", errors.New("Controller public key is not configured"))
		return
	}
	token, expiresAt, err := s.repository.CreateEnrollmentToken(request.Context(), input.NodeID, time.Duration(input.TTLSeconds)*time.Second)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	bundle := struct {
		Version                  int       `json:"version"`
		NodeID                   string    `json:"node_id"`
		Token                    string    `json:"token"`
		ExpiresAt                time.Time `json:"expires_at"`
		ControllerPublicKey      string    `json:"controller_public_key"`
		ControllerKeyFingerprint string    `json:"controller_key_fingerprint"`
		EnrollmentAddress        string    `json:"enrollment_address"`
		ControlAddress           string    `json:"control_address"`
	}{
		Version: 1, NodeID: input.NodeID, Token: token, ExpiresAt: expiresAt,
		ControllerPublicKey: s.config.ControllerPublicKey, ControllerKeyFingerprint: securechannel.Fingerprint(controllerPublicKey),
		EnrollmentAddress: settings.EnrollAddress(), ControlAddress: settings.ControlAddress(),
	}
	encoded, err := json.Marshal(bundle)
	if err != nil {
		s.internalError(writer, "encode node installation bundle", err)
		return
	}
	bundleBase64 := base64.RawURLEncoding.EncodeToString(encoded)
	command := "sudo ./l4way-agent install --bundle-base64 '" + bundleBase64 + "' --enable-fabric"
	prerequisite := "先把与节点架构匹配的 l4way-agent 程序复制到 Linux 主机，再执行命令"
	signingKey := s.config.NodeReleaseSigningPublicKey
	if settings.NodeReleaseKey != "" {
		signingKey = settings.NodeReleaseKey
	}
	if validHTTPSDownloadURL(s.config.NodeInstallerURL) && validHTTPSDownloadURL(s.config.NodeReleaseURL) && signingKey != "" {
		command = "set -o pipefail; curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 '" +
			s.config.NodeInstallerURL + "' | sudo bash -s -- agent --release-url '" +
			s.config.NodeReleaseURL + "' --bundle-base64 '" + bundleBase64 + "' --release-signing-public-key '" + signingKey + "' --enable-fabric"
		prerequisite = "在 Linux 节点终端执行；命令会下载并校验发行包，并固定后续网页升级的签名公钥"
	}
	session := sessionFromContext(request.Context())
	s.auditSession(request.Context(), request, session, "node.install_command.create", "node", input.NodeID, "success", map[string]any{"expires_at": expiresAt})
	writeData(writer, http.StatusCreated, map[string]any{
		"node_id": input.NodeID, "expires_at": expiresAt, "install_command": command, "bundle_base64": bundleBase64,
		"prerequisite": prerequisite,
	})
}

func (s *Server) handleRevokeNode(writer http.ResponseWriter, request *http.Request) {
	s.planMutationMu.RLock()
	defer s.planMutationMu.RUnlock()

	nodeID := request.PathValue("nodeID")
	if err := spec.ValidateIdentifier("node_id", nodeID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	usedByTunnel, err := s.nodeUsedByTunnel(request.Context(), nodeID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if usedByTunnel {
		writeError(writer, http.StatusConflict, "node_in_use", "请先删除或修改使用此节点的线路")
		return
	}
	cleanupPending, err := s.repository.NodeHasPendingForwardCleanup(request.Context(), nodeID)
	if err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	if cleanupPending {
		writeError(writer, http.StatusConflict, "node_cleanup_pending", "该节点仍有转发清理任务；请等待清理完成，或在操作记录中确认残留风险后放弃清理")
		return
	}
	if err := s.repository.RevokeNode(request.Context(), nodeID, s.config.Now().UTC()); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	session := sessionFromContext(request.Context())
	s.auditSession(request.Context(), request, session, "node.revoke", "node", nodeID, "success", nil)
	writer.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleDeleteNode(writer http.ResponseWriter, request *http.Request) {
	nodeID := request.PathValue("nodeID")
	if err := spec.ValidateIdentifier("node_id", nodeID); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := s.repository.DeletePendingNode(request.Context(), nodeID); err != nil {
		s.writeRepositoryError(writer, err)
		return
	}
	session := sessionFromContext(request.Context())
	s.auditSession(request.Context(), request, session, "node.delete", "node", nodeID, "success", map[string]any{"state": "pending"})
	writer.WriteHeader(http.StatusNoContent)
}

func uniqueStrings(values []string) []string {
	if len(values) == 0 {
		return []string{}
	}
	result := values[:0]
	for _, value := range values {
		if len(result) == 0 || result[len(result)-1] != value {
			result = append(result, value)
		}
	}
	return result
}

func validBootstrapAddress(value string) bool {
	value = strings.TrimSpace(value)
	if value == "" || strings.Contains(value, "://") || strings.ContainsAny(value, "\r\n\t \x00") {
		return false
	}
	_, port, err := net.SplitHostPort(value)
	if err != nil {
		return false
	}
	parsed, err := strconv.ParseUint(port, 10, 16)
	return err == nil && parsed != 0
}

func validHTTPSDownloadURL(value string) bool {
	value = strings.TrimSpace(value)
	if value == "" || strings.ContainsAny(value, "'\"#\\\r\n\t \x00") {
		return false
	}
	parsed, err := url.ParseRequestURI(value)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
		return false
	}
	return true
}
