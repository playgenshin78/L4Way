package spec

import (
	"encoding/json"
	"strings"
	"testing"
)

/*
期望状态是用 DisallowUnknownFields 解码的。

这意味着往 DesiredState 上加字段不是一件无害的事：已经部署在外面的旧版本
Agent 见到不认识的字段，会把整份快照判成 INVALID_SNAPSHOT，然后再也应用不了
任何配置——升级 Controller 之后全场节点一起同步失败，而且只能靠逐台升级
Agent 才能恢复。

所以每个新字段都必须满足两件事，这个测试把它们钉住：

 1. 省略时不出现在 JSON 里（omitempty），老 Agent 收到的字节和以前一样；
 2. Controller 只发给声明了对应能力的节点（见 store.applyControllerContact）。
*/
func TestDesiredStateStaysWireCompatibleWhenNewFieldsAreUnset(t *testing.T) {
	desired := DesiredState{
		SchemaVersion: CurrentSchemaVersion,
		NodeID:        "node-a",
		Generation:    7,
		Forwards:      []ForwardSpec{},
	}
	encoded, err := EncodeDesiredJSON(desired)
	if err != nil {
		t.Fatal(err)
	}
	// 没设置的新字段一个都不能出现在线上字节里
	for _, field := range []string{"controller_contact"} {
		if strings.Contains(string(encoded), field) {
			t.Fatalf("unset field %q leaked into the wire format: %s", field, encoded)
		}
	}

	// 反过来：旧 Agent 那份字段集合仍然能被现在的解码器接受
	var generic map[string]any
	if err := json.Unmarshal(encoded, &generic); err != nil {
		t.Fatal(err)
	}
	if _, exists := generic["controller_contact"]; exists {
		t.Fatalf("controller_contact must be omitted when unset: %s", encoded)
	}
}

func TestControllerContactRejectsAddressesAgentsCannotDial(t *testing.T) {
	base := func(contact *ControllerContact) DesiredState {
		return DesiredState{
			SchemaVersion: CurrentSchemaVersion, NodeID: "node-a", Generation: 1,
			Forwards: []ForwardSpec{}, ControllerContact: contact,
		}
	}
	for name, contact := range map[string]*ControllerContact{
		"域名":     {IP: "controller.example.com", EnrollPort: 8443, ControlPort: 9443},
		"IPv6":   {IP: "2001:db8::1", EnrollPort: 8443, ControlPort: 9443},
		"通配地址":   {IP: "0.0.0.0", EnrollPort: 8443, ControlPort: 9443},
		"缺端口":    {IP: "203.0.113.10", EnrollPort: 0, ControlPort: 9443},
		"两个端口相同": {IP: "203.0.113.10", EnrollPort: 9443, ControlPort: 9443},
	} {
		if err := base(contact).Validate(); err == nil {
			t.Fatalf("%s 应当被拒绝：%+v", name, contact)
		}
	}
	if err := base(&ControllerContact{IP: "203.0.113.10", EnrollPort: 8443, ControlPort: 9443}).Validate(); err != nil {
		t.Fatalf("valid contact rejected: %v", err)
	}
}

// Canonical 复制指针，不让调用方顺着它改回原始状态——校验和就是按它算的。
func TestCanonicalCopiesControllerContact(t *testing.T) {
	contact := ControllerContact{IP: "203.0.113.10", EnrollPort: 8443, ControlPort: 9443}
	desired := DesiredState{
		SchemaVersion: CurrentSchemaVersion, NodeID: "node-a", Generation: 1,
		Forwards: []ForwardSpec{}, ControllerContact: &contact,
	}
	canonical := desired.Canonical()
	if canonical.ControllerContact == &contact {
		t.Fatal("Canonical must not share the ControllerContact pointer")
	}
	canonical.ControllerContact.IP = "198.51.100.7"
	if contact.IP != "203.0.113.10" {
		t.Fatalf("Canonical aliased the original contact: %+v", contact)
	}
}
