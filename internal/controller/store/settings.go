package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/netip"
	"strconv"
	"strings"
	"time"
)

/*
Controller 的运行期设置。

这些值以前只活在 systemd 的 env 文件里。改一次要重跑安装器，而「先把 Controller
装上、过几天再接节点」是很自然的用法——旧模型下它做不到。

现在 env / 命令行只负责首次播种，之后以数据库为准。
*/

const (
	SettingNodePublicIP       = "node_public_ip"
	SettingNodeEnrollPort     = "node_enroll_port"
	SettingNodeControlPort    = "node_control_port"
	SettingNodeReleaseKey     = "node_release_signing_public_key"
	SettingAuditRetentionDays = "audit_retention_days"
	SettingUsageRetentionDays = "usage_retention_days"
)

// SystemSettings 是设置的解析后形态。零值代表「没有配置」，不是「配置成 0」。
type SystemSettings struct {
	NodePublicIP    string `json:"node_public_ip"`
	NodeEnrollPort  uint16 `json:"node_enroll_port"`
	NodeControlPort uint16 `json:"node_control_port"`
	NodeReleaseKey  string `json:"node_release_signing_public_key"`
	// 0 表示永久保留。审计和流量分开设，因为体量和用途都不一样：
	// 审计是「谁改了什么」，出事之后要往回翻；流量明细是算账用的，过期就没人看了。
	AuditRetentionDays uint16 `json:"audit_retention_days"`
	UsageRetentionDays uint16 `json:"usage_retention_days"`
}

/*
Configured 表示接入地址三件套齐了没有。没齐就不能生成安装命令。

IP 必须真的能解析成 IPv4，不能只判非空：从旧版本升上来的部署可能配的是域名，
那时候 Configured 会说「已配置」而 EnrollAddress 却给出空字符串，
于是安装命令里带着一个空地址发出去——那台新节点要等到连不上才暴露问题。
*/
func (s SystemSettings) Configured() bool {
	if s.NodeEnrollPort == 0 || s.NodeControlPort == 0 {
		return false
	}
	address, err := netip.ParseAddr(s.NodePublicIP)
	return err == nil && address.Unmap().Is4()
}

// EnrollAddress 和 ControlAddress 是 Agent 真正会去连的两个地址。
func (s SystemSettings) EnrollAddress() string {
	return s.addressWithPort(s.NodeEnrollPort)
}

func (s SystemSettings) ControlAddress() string {
	return s.addressWithPort(s.NodeControlPort)
}

func (s SystemSettings) addressWithPort(port uint16) string {
	if !s.Configured() {
		return ""
	}
	address, err := netip.ParseAddr(s.NodePublicIP)
	if err != nil {
		return ""
	}
	return netip.AddrPortFrom(address, port).String()
}

/*
ValidateNodePublicIP 只收 IPv4 字面量。

不收域名，也不收 URL。Agent 和 Controller 之间是 Noise/AES 的裸 TCP，不是 HTTP：
套一层 DNS 只是多一个能在最坏时刻失效的依赖，而经过 CDN 或反向代理之后这条连接
根本建不起来——那时候的报错还会指向完全无关的地方。地址就是地址，写清楚。
*/
func ValidateNodePublicIP(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", errors.New("节点接入 IP 不能为空")
	}
	if strings.Contains(value, "://") || strings.ContainsAny(value, "/\\ \t\r\n\x00") {
		return "", errors.New("节点接入地址只填 IP，不要带协议、路径或端口")
	}
	address, err := netip.ParseAddr(value)
	if err != nil {
		return "", errors.New("节点接入地址必须是 IPv4 字面量，不支持域名")
	}
	address = address.Unmap()
	if !address.Is4() {
		return "", errors.New("节点接入地址必须是 IPv4，暂不支持 IPv6")
	}
	if address.IsUnspecified() || address.IsMulticast() || address.IsLoopback() {
		return "", errors.New("节点接入地址必须是 Agent 真的能连上的地址")
	}
	return address.String(), nil
}

func ValidatePort(value int, label string) (uint16, error) {
	if value < 1 || value > 65535 {
		return 0, fmt.Errorf("%s必须在 1–65535 之间", label)
	}
	return uint16(value), nil
}

// ReadSystemSettings 读出全部设置。表里没有的键留零值，由调用方决定怎么兜底。
func (s *Store) ReadSystemSettings(ctx context.Context) (SystemSettings, error) {
	rows, err := s.pool.Query(ctx, `SELECT key,value FROM system_settings`)
	if err != nil {
		return SystemSettings{}, fmt.Errorf("read system settings: %w", err)
	}
	defer rows.Close()
	values := make(map[string]string)
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return SystemSettings{}, fmt.Errorf("scan system setting: %w", err)
		}
		values[key] = value
	}
	if err := rows.Err(); err != nil {
		return SystemSettings{}, fmt.Errorf("iterate system settings: %w", err)
	}
	return SystemSettings{
		NodePublicIP:       values[SettingNodePublicIP],
		NodeReleaseKey:     values[SettingNodeReleaseKey],
		NodeEnrollPort:     parseUint16(values[SettingNodeEnrollPort]),
		NodeControlPort:    parseUint16(values[SettingNodeControlPort]),
		AuditRetentionDays: parseUint16(values[SettingAuditRetentionDays]),
		UsageRetentionDays: parseUint16(values[SettingUsageRetentionDays]),
	}, nil
}

func parseUint16(raw string) uint16 {
	parsed, err := strconv.ParseUint(strings.TrimSpace(raw), 10, 16)
	if err != nil {
		return 0
	}
	return uint16(parsed)
}

func settingPairs(settings SystemSettings) [][2]string {
	return [][2]string{
		{SettingNodePublicIP, settings.NodePublicIP},
		{SettingNodeEnrollPort, strconv.FormatUint(uint64(settings.NodeEnrollPort), 10)},
		{SettingNodeControlPort, strconv.FormatUint(uint64(settings.NodeControlPort), 10)},
		{SettingNodeReleaseKey, settings.NodeReleaseKey},
		{SettingAuditRetentionDays, strconv.FormatUint(uint64(settings.AuditRetentionDays), 10)},
		{SettingUsageRetentionDays, strconv.FormatUint(uint64(settings.UsageRetentionDays), 10)},
	}
}

// WriteSystemSettings 整体替换设置。一次事务写完，读到一半的组合不存在。
func (s *Store) WriteSystemSettings(ctx context.Context, settings SystemSettings) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin system settings write: %w", err)
	}
	defer tx.Rollback(ctx)
	for _, pair := range settingPairs(settings) {
		if _, err := tx.Exec(ctx, `
INSERT INTO system_settings(key,value,updated_at) VALUES ($1,$2,CURRENT_TIMESTAMP)
ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`, pair[0], pair[1]); err != nil {
			return fmt.Errorf("write system setting %s: %w", pair[0], err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit system settings: %w", err)
	}
	return nil
}

/*
SeedSystemSettings 只在表里还没有这一项时写入。

升级现有部署时用它把 env 文件里的值搬进数据库：老部署重启一次就完成迁移，
既不会覆盖用户后来在面板上改过的值，也不需要谁手动跑一遍什么命令。
*/
func (s *Store) SeedSystemSettings(ctx context.Context, settings SystemSettings) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin system settings seed: %w", err)
	}
	defer tx.Rollback(ctx)
	for _, pair := range settingPairs(settings) {
		// 空值不播种：它代表「命令行也没给」，不该把一个空串固化进表里，
		// 否则以后就分不清「没配过」和「配成了空」。保留期例外，它总有默认值。
		retention := pair[0] == SettingAuditRetentionDays || pair[0] == SettingUsageRetentionDays
		if pair[1] == "" || (pair[1] == "0" && !retention) {
			continue
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO system_settings(key,value) VALUES ($1,$2) ON CONFLICT(key) DO NOTHING`,
			pair[0], pair[1]); err != nil {
			return fmt.Errorf("seed system setting %s: %w", pair[0], err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit system settings seed: %w", err)
	}
	return nil
}

// NodeContactAddress 是某台节点已经确认收到的接入地址。
type NodeContactAddress struct {
	NodeID         string     `json:"node_id"`
	IP             string     `json:"ip"`
	EnrollPort     uint16     `json:"enroll_port"`
	ControlPort    uint16     `json:"control_port"`
	AcknowledgedAt *time.Time `json:"acknowledged_at,omitempty"`
}

// Matches 判断这台节点确认的地址是不是当前设置。不匹配就说明它还停在旧地址上。
func (a NodeContactAddress) Matches(settings SystemSettings) bool {
	return a.IP == settings.NodePublicIP &&
		a.EnrollPort == settings.NodeEnrollPort &&
		a.ControlPort == settings.NodeControlPort
}

func (s *Store) RecordNodeContactAddress(ctx context.Context, nodeID string, settings SystemSettings, at time.Time) error {
	if _, err := s.pool.Exec(ctx, `
INSERT INTO node_contact_addresses(node_id,acknowledged_ip,acknowledged_enroll_port,acknowledged_control_port,acknowledged_at)
VALUES ($1,$2,$3,$4,$5)
ON CONFLICT(node_id) DO UPDATE SET
  acknowledged_ip=excluded.acknowledged_ip,
  acknowledged_enroll_port=excluded.acknowledged_enroll_port,
  acknowledged_control_port=excluded.acknowledged_control_port,
  acknowledged_at=excluded.acknowledged_at`,
		nodeID, settings.NodePublicIP, settings.NodeEnrollPort, settings.NodeControlPort, at.UTC()); err != nil {
		return fmt.Errorf("record node contact address: %w", err)
	}
	return nil
}

func (s *Store) ListNodeContactAddresses(ctx context.Context) (map[string]NodeContactAddress, error) {
	rows, err := s.pool.Query(ctx, `
SELECT node_id,acknowledged_ip,acknowledged_enroll_port,acknowledged_control_port,acknowledged_at
FROM node_contact_addresses`)
	if err != nil {
		return nil, fmt.Errorf("list node contact addresses: %w", err)
	}
	defer rows.Close()
	result := make(map[string]NodeContactAddress)
	for rows.Next() {
		var item NodeContactAddress
		var enroll, control int64
		var acknowledged sql.NullTime
		if err := rows.Scan(&item.NodeID, &item.IP, &enroll, &control, &acknowledged); err != nil {
			return nil, fmt.Errorf("scan node contact address: %w", err)
		}
		item.EnrollPort = uint16(enroll)
		item.ControlPort = uint16(control)
		if acknowledged.Valid {
			at := acknowledged.Time.UTC()
			item.AcknowledgedAt = &at
		}
		result[item.NodeID] = item
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate node contact addresses: %w", err)
	}
	return result, nil
}

/*
PruneRetainedData 按保留期删掉过期的审计和流量明细。

流量只删明细（usage_batches，级联带走 usage_deltas）；usage_rollups 是累计总量，
「历史累计」那个数字读的就是它，删掉等于把账抹了。
*/
func (s *Store) PruneRetainedData(ctx context.Context, settings SystemSettings, now time.Time) (auditDeleted, usageDeleted int64, err error) {
	if settings.AuditRetentionDays > 0 {
		cutoff := now.UTC().AddDate(0, 0, -int(settings.AuditRetentionDays))
		result, execErr := s.pool.Exec(ctx, `DELETE FROM management_audit_events WHERE created_at < $1`, cutoff)
		if execErr != nil {
			return 0, 0, fmt.Errorf("prune audit events: %w", execErr)
		}
		auditDeleted = result.RowsAffected()
	}
	if settings.UsageRetentionDays > 0 {
		cutoff := now.UTC().AddDate(0, 0, -int(settings.UsageRetentionDays))
		result, execErr := s.pool.Exec(ctx, `DELETE FROM usage_batches WHERE observed_at < $1`, cutoff)
		if execErr != nil {
			return auditDeleted, 0, fmt.Errorf("prune usage batches: %w", execErr)
		}
		usageDeleted = result.RowsAffected()
	}
	return auditDeleted, usageDeleted, nil
}
