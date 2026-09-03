package management

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"l4way.local/l4way/internal/controller/iam"
	"l4way.local/l4way/internal/controller/store"
	"l4way.local/l4way/internal/securechannel"
)

func newSettingsServer(t *testing.T) (*httptest.Server, *http.Client, string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	repository, err := store.Open(ctx, filepath.Join(t.TempDir(), "l4way.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { repository.Close() })
	if err := repository.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	hash, err := iam.HashPassword("owner-password-for-settings-test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repository.CreateOwner(ctx, "owner", "Owner", hash); err != nil {
		t.Fatal(err)
	}
	identity, err := securechannel.GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	server, err := New(repository, slog.New(slog.NewTextHandler(io.Discard, nil)), Config{
		SessionTTL: time.Hour, ControllerPublicKey: securechannel.EncodePublicKey(identity.Public),
	})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewServer(server.Handler())
	t.Cleanup(httpServer.Close)
	client := testHTTPClient(t)
	login := requestJSON(t, client, http.MethodPost, httpServer.URL+"/api/v1/auth/login",
		`{"username":"owner","password":"owner-password-for-settings-test"}`, "")
	if login.status != http.StatusOK {
		t.Fatalf("login status=%d body=%s", login.status, login.body)
	}
	return httpServer, client, cookieValue(t, client, httpServer.URL, csrfCookieName)
}

func readSettings(t *testing.T, body []byte) settingsView {
	t.Helper()
	var envelope struct {
		Data settingsView `json:"data"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		t.Fatalf("decode settings: %v body=%s", err, body)
	}
	return envelope.Data
}

func TestSystemSettingsOnlyAcceptIPv4AndCustomPorts(t *testing.T) {
	httpServer, client, csrf := newSettingsServer(t)
	url := httpServer.URL + "/api/v1/system/settings"

	// 全新部署没有配过地址，就该说"未配置"，而不是编一个出来
	initial := requestJSON(t, client, http.MethodGet, url, "", "")
	if initial.status != http.StatusOK {
		t.Fatalf("get settings status=%d body=%s", initial.status, initial.body)
	}
	if view := readSettings(t, initial.body); view.Configured {
		t.Fatalf("fresh install should not report a configured contact: %+v", view)
	}

	// 域名、URL、带端口的地址一律拒绝：Agent 通道不是 HTTP，域名只是多一个
	// 能在最坏时刻失效的依赖。
	for _, payload := range []string{
		`{"node_public_ip":"controller.example.com","node_enroll_port":8443,"node_control_port":9443}`,
		`{"node_public_ip":"https://203.0.113.10","node_enroll_port":8443,"node_control_port":9443}`,
		`{"node_public_ip":"203.0.113.10:8443","node_enroll_port":8443,"node_control_port":9443}`,
		`{"node_public_ip":"0.0.0.0","node_enroll_port":8443,"node_control_port":9443}`,
		`{"node_public_ip":"2001:db8::1","node_enroll_port":8443,"node_control_port":9443}`,
	} {
		response := requestJSON(t, client, http.MethodPut, url, payload, csrf)
		if response.status != http.StatusBadRequest {
			t.Fatalf("payload %s should be rejected, got status=%d body=%s", payload, response.status, response.body)
		}
	}

	// 两个端口撞在一起时 Controller 起不来，而那个错误要到重启之后才出现
	same := requestJSON(t, client, http.MethodPut, url,
		`{"node_public_ip":"203.0.113.10","node_enroll_port":9443,"node_control_port":9443}`, csrf)
	if same.status != http.StatusBadRequest {
		t.Fatalf("identical ports should be rejected, got status=%d body=%s", same.status, same.body)
	}

	// 端口不是 8443/9443 也完全可以
	saved := requestJSON(t, client, http.MethodPut, url,
		`{"node_public_ip":"203.0.113.10","node_enroll_port":18443,"node_control_port":19443,"audit_retention_days":30,"usage_retention_days":0}`, csrf)
	if saved.status != http.StatusOK {
		t.Fatalf("save status=%d body=%s", saved.status, saved.body)
	}
	view := readSettings(t, saved.body)
	if !view.Configured || view.NodePublicIP != "203.0.113.10" || view.NodeEnrollPort != 18443 || view.NodeControlPort != 19443 {
		t.Fatalf("unexpected saved settings: %+v", view)
	}
	if view.AuditRetentionDays != 30 || view.UsageRetentionDays != 0 {
		t.Fatalf("unexpected retention: %+v", view)
	}

	// 保留期上限：再长就该交给备份和归档，不该指望一个 SQLite 单文件扛着
	tooLong := requestJSON(t, client, http.MethodPut, url, `{"audit_retention_days":4000}`, csrf)
	if tooLong.status != http.StatusBadRequest {
		t.Fatalf("4000-day retention should be rejected, got status=%d body=%s", tooLong.status, tooLong.body)
	}

	// 改完之后重新读，值要还在
	again := readSettings(t, requestJSON(t, client, http.MethodGet, url, "", "").body)
	if again.NodeEnrollPort != 18443 || again.NodeControlPort != 19443 {
		t.Fatalf("settings did not persist: %+v", again)
	}
}

func TestInstallCommandFollowsSettingsNotStartupFlags(t *testing.T) {
	httpServer, client, csrf := newSettingsServer(t)

	// 还没配地址时不许生成安装命令：一条指向空地址的命令比没有命令更糟
	blocked := requestJSON(t, client, http.MethodPost, httpServer.URL+"/api/v1/nodes/install-command",
		`{"node_id":"node-a","ttl_seconds":900}`, csrf)
	if blocked.status != http.StatusConflict {
		t.Fatalf("install command without contact should be blocked, got status=%d body=%s", blocked.status, blocked.body)
	}

	saved := requestJSON(t, client, http.MethodPut, httpServer.URL+"/api/v1/system/settings",
		`{"node_public_ip":"203.0.113.10","node_enroll_port":18443,"node_control_port":19443}`, csrf)
	if saved.status != http.StatusOK {
		t.Fatalf("save settings status=%d body=%s", saved.status, saved.body)
	}

	// 面板上刚改完的地址必须立刻反映到下一条安装命令里
	created := requestJSON(t, client, http.MethodPost, httpServer.URL+"/api/v1/nodes/install-command",
		`{"node_id":"node-a","ttl_seconds":900}`, csrf)
	if created.status != http.StatusCreated {
		t.Fatalf("install command status=%d body=%s", created.status, created.body)
	}
	var envelope struct {
		Data struct {
			BundleBase64 string `json:"bundle_base64"`
		} `json:"data"`
	}
	if err := json.Unmarshal(created.body, &envelope); err != nil {
		t.Fatalf("decode install command: %v", err)
	}
	decoded, err := base64.RawURLEncoding.DecodeString(envelope.Data.BundleBase64)
	if err != nil {
		t.Fatalf("decode bundle: %v", err)
	}
	var bundle struct {
		EnrollmentAddress string `json:"enrollment_address"`
		ControlAddress    string `json:"control_address"`
	}
	if err := json.Unmarshal(decoded, &bundle); err != nil {
		t.Fatalf("parse bundle: %v", err)
	}
	if bundle.EnrollmentAddress != "203.0.113.10:18443" || bundle.ControlAddress != "203.0.113.10:19443" {
		t.Fatalf("bundle carries stale addresses: %+v", bundle)
	}
}
