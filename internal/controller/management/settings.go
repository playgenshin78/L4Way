package management

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"

	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/release"
)

/*
Controller 设置的管理接口。

接入地址原来只能在安装时给一次，之后想改就得重跑安装器——而「先把 Controller
装上、过阵子再接节点」是最常见的用法。现在这些值存在数据库里，命令行参数只
负责首次播种，面板可以随时改。
*/

type settingsView struct {
	NodePublicIP       string `json:"node_public_ip"`
	NodeEnrollPort     uint16 `json:"node_enroll_port"`
	NodeControlPort    uint16 `json:"node_control_port"`
	NodeReleaseKey     string `json:"node_release_signing_public_key"`
	AuditRetentionDays uint16 `json:"audit_retention_days"`
	UsageRetentionDays uint16 `json:"usage_retention_days"`
	Configured         bool   `json:"configured"`
	// 改了地址之后，哪些节点还停在旧值上。空数组表示全部跟上了。
	PendingNodes []pendingContactView `json:"pending_nodes"`
}

type pendingContactView struct {
	NodeID string `json:"node_id"`
	// 这台机器现在实际在用的地址。空字符串表示它还没应用过任何带地址的配置，
	// 也就是仍然在用安装时写进 systemd unit 的那个出厂地址。
	CurrentAddress string `json:"current_address,omitempty"`
	Online         bool   `json:"online"`
}

type settingsInput struct {
	NodePublicIP       *string `json:"node_public_ip"`
	NodeEnrollPort     *int    `json:"node_enroll_port"`
	NodeControlPort    *int    `json:"node_control_port"`
	NodeReleaseKey     *string `json:"node_release_signing_public_key"`
	AuditRetentionDays *int    `json:"audit_retention_days"`
	UsageRetentionDays *int    `json:"usage_retention_days"`
}

/*
currentSettings 每次都直接读库，不做缓存。

读的频率很低（生成安装命令、系统状态、设置页），而缓存一旦和「面板刚改完」
错开，用户看到的就是一条指向旧地址的安装命令——那种 bug 极难在事后复现。
*/
func (s *Server) currentSettings(ctx context.Context) (store.SystemSettings, error) {
	settings, err := s.repository.ReadSystemSettings(ctx)
	if err != nil {
		return store.SystemSettings{}, err
	}
	/*
	 * 表里还没有地址时回落到启动参数。
	 *
	 * 正常路径上 Controller 启动时会播种一次，走不到这里；但管理面不该假设
	 * 那一步一定发生过——嵌入式用法、测试装配，都是直接 New 出一个 Server。
	 * 没有这层回落，那些场景下一条本来配好的安装命令会变成"未配置"。
	 */
	if !settings.Configured() {
		if ip, enroll, control, ok := splitConfiguredContact(s.config.PublicEnrollmentAddress, s.config.PublicControlAddress); ok {
			settings.NodePublicIP, settings.NodeEnrollPort, settings.NodeControlPort = ip, enroll, control
		}
	}
	if settings.NodeReleaseKey == "" {
		settings.NodeReleaseKey = strings.TrimSpace(s.config.NodeReleaseSigningPublicKey)
	}
	return settings, nil
}

// splitConfiguredContact 把两条 host:port 拆回 IP + 两个端口。
// 两条地址的主机不一致时判为不可用：那种组合在新模型里没有对应表达，
// 硬挑一个只会让面板显示一个用户从来没配过的地址。
func splitConfiguredContact(enrollAddress, controlAddress string) (string, uint16, uint16, bool) {
	enrollHost, enrollPort, err := net.SplitHostPort(strings.TrimSpace(enrollAddress))
	if err != nil {
		return "", 0, 0, false
	}
	controlHost, controlPort, err := net.SplitHostPort(strings.TrimSpace(controlAddress))
	if err != nil || controlHost != enrollHost {
		return "", 0, 0, false
	}
	// 老部署可能配的是域名。新模型只认 IPv4，所以这里连同格式一起校验：
	// 带不过来的值宁可显示成「未配置」，让用户在设置页明确填一次，
	// 也好过让面板显示一个实际上生成不出安装命令的地址。
	if _, err := store.ValidateNodePublicIP(enrollHost); err != nil {
		return "", 0, 0, false
	}
	enroll, err := strconv.ParseUint(enrollPort, 10, 16)
	if err != nil || enroll == 0 {
		return "", 0, 0, false
	}
	control, err := strconv.ParseUint(controlPort, 10, 16)
	if err != nil || control == 0 {
		return "", 0, 0, false
	}
	return enrollHost, uint16(enroll), uint16(control), true
}

func (s *Server) handleGetSettings(writer http.ResponseWriter, request *http.Request) {
	settings, err := s.currentSettings(request.Context())
	if err != nil {
		s.internalError(writer, "read system settings", err)
		return
	}
	writeData(writer, http.StatusOK, s.settingsView(request.Context(), settings))
}

func (s *Server) settingsView(ctx context.Context, settings store.SystemSettings) settingsView {
	view := settingsView{
		NodePublicIP:       settings.NodePublicIP,
		NodeEnrollPort:     settings.NodeEnrollPort,
		NodeControlPort:    settings.NodeControlPort,
		NodeReleaseKey:     settings.NodeReleaseKey,
		AuditRetentionDays: settings.AuditRetentionDays,
		UsageRetentionDays: settings.UsageRetentionDays,
		Configured:         settings.Configured(),
		PendingNodes:       []pendingContactView{},
	}
	if !settings.Configured() {
		return view
	}
	nodes, err := s.repository.ListNodes(ctx, 500, 0)
	if err != nil {
		// 读不到节点列表不该让整个设置页打不开：地址本身仍然是准的，
		// 少的只是"谁还没跟上"这一栏。
		return view
	}
	now := s.config.Now().UTC()
	for _, node := range nodes {
		if node.RevokedAt != nil {
			continue
		}
		/*
		 * 「有没有确认」直接从这台机器已应用的那份期望状态里读，不另记一本账。
		 *
		 * 期望状态本来就带 generation 和 ack：它确认了第 N 代，就等于确认了
		 * 第 N 代里的地址。之前用一张单独的表记这件事，而那张表的写入路径
		 * 根本没接上——结果每台机器都永远显示"未确认"。
		 */
		applied, exists, err := s.repository.AppliedDesiredState(ctx, node.ID)
		if err != nil {
			continue
		}
		current := ""
		if exists && applied.ControllerContact != nil {
			current = applied.ControllerContact.IP
			if applied.ControllerContact.IP == settings.NodePublicIP &&
				applied.ControllerContact.EnrollPort == settings.NodeEnrollPort &&
				applied.ControllerContact.ControlPort == settings.NodeControlPort {
				continue
			}
		}
		view.PendingNodes = append(view.PendingNodes, pendingContactView{
			NodeID:         node.ID,
			CurrentAddress: current,
			Online:         node.LastSeenAt != nil && now.Sub(node.LastSeenAt.UTC()) <= s.config.NodeOfflineAfter,
		})
	}
	return view
}

func (s *Server) handleUpdateSettings(writer http.ResponseWriter, request *http.Request) {
	var input settingsInput
	if err := json.NewDecoder(http.MaxBytesReader(writer, request.Body, 16<<10)).Decode(&input); err != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request", "请求体不是合法 JSON")
		return
	}
	settings, err := s.currentSettings(request.Context())
	if err != nil {
		s.internalError(writer, "read system settings", err)
		return
	}
	previous := settings

	if input.NodePublicIP != nil {
		address, err := store.ValidateNodePublicIP(*input.NodePublicIP)
		if err != nil {
			writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		settings.NodePublicIP = address
	}
	if input.NodeEnrollPort != nil {
		port, err := store.ValidatePort(*input.NodeEnrollPort, "接入端口")
		if err != nil {
			writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		settings.NodeEnrollPort = port
	}
	if input.NodeControlPort != nil {
		port, err := store.ValidatePort(*input.NodeControlPort, "控制端口")
		if err != nil {
			writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		settings.NodeControlPort = port
	}
	// 两个端口不能撞：它们是两个独立的监听，配成同一个值时 Controller 起不来，
	// 而那个错误会在重启之后才出现，离这次保存已经很远了。
	if settings.NodeEnrollPort != 0 && settings.NodeEnrollPort == settings.NodeControlPort {
		writeError(writer, http.StatusBadRequest, "invalid_request", "接入端口和控制端口不能相同")
		return
	}
	if input.NodeReleaseKey != nil {
		key := strings.TrimSpace(*input.NodeReleaseKey)
		if key != "" {
			// 复用发布流程用的那份归一化，格式判断只有一处
			normalized, err := release.NormalizePublicKey(key)
			if err != nil {
				writeError(writer, http.StatusBadRequest, "invalid_request", "发行签名公钥必须是 base64 编码的 Ed25519 公钥")
				return
			}
			key = normalized
		}
		settings.NodeReleaseKey = key
	}
	if input.AuditRetentionDays != nil {
		days, err := retentionDays(*input.AuditRetentionDays, "审计保留天数")
		if err != nil {
			writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		settings.AuditRetentionDays = days
	}
	if input.UsageRetentionDays != nil {
		days, err := retentionDays(*input.UsageRetentionDays, "流量明细保留天数")
		if err != nil {
			writeError(writer, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		settings.UsageRetentionDays = days
	}

	if err := s.repository.WriteSystemSettings(request.Context(), settings); err != nil {
		s.internalError(writer, "write system settings", err)
		return
	}

	/*
	 * 地址变了就重新发布一次期望状态：新地址通过 desired state 下发给每台节点，
	 * 节点确认之后自己改掉启动参数。这条路是现成的、带 generation 和 ack 的，
	 * 所以"谁已经跟上"不需要另做一套记账。
	 */
	addressChanged := previous.NodePublicIP != settings.NodePublicIP ||
		previous.NodeEnrollPort != settings.NodeEnrollPort ||
		previous.NodeControlPort != settings.NodeControlPort
	if addressChanged && settings.Configured() {
		if err := s.republishForContactChange(request.Context()); err != nil {
			s.logger.Warn("republish desired state after contact change", "error", err)
		}
	}

	session := sessionFromContext(request.Context())
	changed := changedSettingNames(previous, settings)
	s.auditSession(request.Context(), request, session, "system.settings.update", "system", "settings", "success",
		map[string]any{"changed": changed})

	settings, err = s.currentSettings(request.Context())
	if err != nil {
		s.internalError(writer, "read system settings", err)
		return
	}
	writeData(writer, http.StatusOK, s.settingsView(request.Context(), settings))
}

// republishForContactChange 用当前计划重新编译一次期望状态，让新地址随之下发。
func (s *Server) republishForContactChange(ctx context.Context) error {
	record, err := s.repository.ActiveClusterPlan(ctx, s.config.PlanID)
	if err != nil {
		return err
	}
	_, err = s.repository.ApplyClusterPlan(ctx, record.Plan, "system:settings")
	return err
}

func retentionDays(value int, label string) (uint16, error) {
	// 0 = 永久保留。上限 3650 天：再长就不该指望一个 SQLite 单文件扛着了，
	// 那是备份和归档要解决的问题。
	if value < 0 || value > 3650 {
		return 0, fmt.Errorf("%s必须在 0–3650 之间，0 表示永久保留", label)
	}
	return uint16(value), nil
}

func changedSettingNames(previous, next store.SystemSettings) []string {
	changed := []string{}
	if previous.NodePublicIP != next.NodePublicIP {
		changed = append(changed, store.SettingNodePublicIP)
	}
	if previous.NodeEnrollPort != next.NodeEnrollPort {
		changed = append(changed, store.SettingNodeEnrollPort)
	}
	if previous.NodeControlPort != next.NodeControlPort {
		changed = append(changed, store.SettingNodeControlPort)
	}
	if previous.NodeReleaseKey != next.NodeReleaseKey {
		changed = append(changed, store.SettingNodeReleaseKey)
	}
	if previous.AuditRetentionDays != next.AuditRetentionDays {
		changed = append(changed, store.SettingAuditRetentionDays)
	}
	if previous.UsageRetentionDays != next.UsageRetentionDays {
		changed = append(changed, store.SettingUsageRetentionDays)
	}
	return changed
}
