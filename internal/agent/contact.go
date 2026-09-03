package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"l4way.local/l4way/internal/spec"
)

/*
Agent 记住的 Controller 接入地址。

原来这个地址烧在 systemd unit 的 ExecStart 里，管理员在面板上改了地址之后
没有任何办法把它送到已经装好的机器上——只能一台台上机改文件。

现在它跟着期望状态下发，落在这个文件里。启动参数 --controller 退化成
「出厂地址」：安装时写进去，之后一直留着当回落。

两个地址都留着是有意的。新地址只能从旧地址那条连接告诉 Agent，当时离线的
机器收不到；如果 Agent 只认新地址，它醒来就再也连不上任何人了。留着旧的，
它至少还能回到原处被重新通知一次。
*/

const contactFileName = "controller-contact.json"

type ContactRecord struct {
	IP          string `json:"ip"`
	EnrollPort  uint16 `json:"enroll_port"`
	ControlPort uint16 `json:"control_port"`
	// 收到这个地址时的期望状态代数，只用于日志和排查。
	Generation uint64 `json:"generation,omitempty"`
}

func (c ContactRecord) Empty() bool {
	return c.IP == "" || c.ControlPort == 0
}

// ControlTarget 是 gRPC 控制通道要连的 host:port。
func (c ContactRecord) ControlTarget() string {
	if c.Empty() {
		return ""
	}
	return c.IP + ":" + strconv.FormatUint(uint64(c.ControlPort), 10)
}

func (c ContactRecord) SameAs(contact spec.ControllerContact) bool {
	return c.IP == contact.IP && c.EnrollPort == contact.EnrollPort && c.ControlPort == contact.ControlPort
}

func contactPath(stateDirectory string) string {
	return filepath.Join(stateDirectory, contactFileName)
}

// LoadContact 读回上次记住的地址。文件不存在不是错误：新装的机器本来就没有。
func LoadContact(stateDirectory string) (ContactRecord, error) {
	raw, err := os.ReadFile(contactPath(stateDirectory))
	if errors.Is(err, os.ErrNotExist) {
		return ContactRecord{}, nil
	}
	if err != nil {
		return ContactRecord{}, fmt.Errorf("read controller contact: %w", err)
	}
	var record ContactRecord
	if err := json.Unmarshal(raw, &record); err != nil {
		// 文件损坏时当作没有：回落到出厂地址，总好过让 Agent 起不来。
		return ContactRecord{}, nil
	}
	return record, nil
}

// SaveContact 原子写入。先写临时文件再改名，中途断电不会留下半个文件。
func SaveContact(stateDirectory string, record ContactRecord) error {
	if record.Empty() {
		return errors.New("controller contact must have an IP and a control port")
	}
	encoded, err := json.Marshal(record)
	if err != nil {
		return fmt.Errorf("encode controller contact: %w", err)
	}
	if err := os.MkdirAll(stateDirectory, 0o700); err != nil {
		return fmt.Errorf("create agent state directory: %w", err)
	}
	temporary := contactPath(stateDirectory) + ".tmp"
	if err := os.WriteFile(temporary, encoded, 0o600); err != nil {
		return fmt.Errorf("write controller contact: %w", err)
	}
	if err := os.Rename(temporary, contactPath(stateDirectory)); err != nil {
		os.Remove(temporary)
		return fmt.Errorf("commit controller contact: %w", err)
	}
	return nil
}

/*
ControlTargets 按优先级给出该依次尝试的控制通道地址。

记住的地址排在前面，出厂地址垫底；两者相同时只出现一次。
*/
func ControlTargets(remembered ContactRecord, factory string) []string {
	targets := make([]string, 0, 2)
	if target := remembered.ControlTarget(); target != "" {
		targets = append(targets, target)
	}
	if factory != "" && (len(targets) == 0 || targets[0] != factory) {
		targets = append(targets, factory)
	}
	return targets
}
