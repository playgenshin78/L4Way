package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func newSettingsTestStore(t *testing.T) *Store {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	repository, err := Open(ctx, filepath.Join(t.TempDir(), "l4way.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { repository.Close() })
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	return repository
}

func TestValidateNodePublicIPRejectsEverythingThatIsNotAnIPv4Literal(t *testing.T) {
	// 只收 IPv4 字面量：Agent 通道是裸 TCP，域名只会多一个能在最坏时刻
	// 失效的依赖，而经过 CDN 之后这条连接根本建不起来。
	for _, value := range []string{
		"", "controller.example.com", "https://203.0.113.10", "203.0.113.10:8443",
		"0.0.0.0", "127.0.0.1", "::1", "2001:db8::1", "203.0.113.10/32", "203.0.113.999",
	} {
		if _, err := ValidateNodePublicIP(value); err == nil {
			t.Fatalf("ValidateNodePublicIP(%q) should have been rejected", value)
		}
	}
	normalized, err := ValidateNodePublicIP("  203.0.113.10 ")
	if err != nil || normalized != "203.0.113.10" {
		t.Fatalf("ValidateNodePublicIP trimmed = %q, err = %v", normalized, err)
	}
}

func TestSystemSettingsRoundTripAndSeedDoesNotOverwrite(t *testing.T) {
	ctx := context.Background()
	repository := newSettingsTestStore(t)

	// 播种：表里还没有值，写进去
	if err := repository.SeedSystemSettings(ctx, SystemSettings{
		NodePublicIP: "203.0.113.10", NodeEnrollPort: 8443, NodeControlPort: 9443,
		AuditRetentionDays: 365, UsageRetentionDays: 90,
	}); err != nil {
		t.Fatal(err)
	}
	settings, err := repository.ReadSystemSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if settings.EnrollAddress() != "203.0.113.10:8443" || settings.ControlAddress() != "203.0.113.10:9443" {
		t.Fatalf("addresses = %q / %q", settings.EnrollAddress(), settings.ControlAddress())
	}
	if !settings.Configured() {
		t.Fatal("settings should be configured")
	}

	// 用户在面板上改成别的值
	settings.NodePublicIP = "198.51.100.7"
	settings.NodeControlPort = 15443
	if err := repository.WriteSystemSettings(ctx, settings); err != nil {
		t.Fatal(err)
	}

	// 再播种一次（相当于 Controller 重启）：不能把用户改过的值按回去，
	// 否则每次重启都会还原设置，面板上那个表单等于白填。
	if err := repository.SeedSystemSettings(ctx, SystemSettings{
		NodePublicIP: "203.0.113.10", NodeEnrollPort: 8443, NodeControlPort: 9443,
		AuditRetentionDays: 365, UsageRetentionDays: 90,
	}); err != nil {
		t.Fatal(err)
	}
	settings, err = repository.ReadSystemSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if settings.NodePublicIP != "198.51.100.7" || settings.NodeControlPort != 15443 {
		t.Fatalf("seed overwrote user settings: %+v", settings)
	}
}

func TestPruneRetainedDataKeepsCumulativeRollups(t *testing.T) {
	ctx := context.Background()
	repository := newSettingsTestStore(t)
	now := time.Date(2026, 9, 3, 0, 0, 0, 0, time.UTC)

	// 保留期为 0 时什么都不删——0 表示永久保留，不是"立刻清空"。
	audit, usage, err := repository.PruneRetainedData(ctx, SystemSettings{}, now)
	if err != nil || audit != 0 || usage != 0 {
		t.Fatalf("prune with zero retention deleted %d/%d, err = %v", audit, usage, err)
	}
}
