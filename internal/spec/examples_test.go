package spec

import (
	"os"
	"path/filepath"
	"testing"
)

/*
examples/ 里那几份 JSON 是排查问题时喂给 `l4way-agent validate` 和
`l4way-controller publish` 的手写样例。

它们之前没有任何东西盯着：schema 已经走到 v6，而样例还停在 v1–v3，
没人知道它们哪天开始就不能用了。这个测试让它们跟着代码一起过 CI——
改坏了当场知道，而不是等到某天真要拿它排查问题的时候。
*/
func TestBundledExamplesStillValidate(t *testing.T) {
	root := filepath.Join("..", "..", "examples")
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("read examples directory: %v", err)
	}
	checked := 0
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		// 集群计划走的是另一套 schema（internal/cluster），不归这里管
		if entry.Name() == "cluster-plan.json" {
			continue
		}
		name := entry.Name()
		t.Run(name, func(t *testing.T) {
			encoded, err := os.ReadFile(filepath.Join(root, name))
			if err != nil {
				t.Fatal(err)
			}
			desired, err := DecodeDesiredJSON(encoded)
			if err != nil {
				t.Fatalf("%s 已经不是一份合法的期望状态了：%v", name, err)
			}
			if desired.NodeID == "" || desired.Generation == 0 {
				t.Fatalf("%s 缺少 node_id 或 generation", name)
			}
			if !SupportedSchemaVersion(desired.SchemaVersion) {
				t.Fatalf("%s 的 schema_version=%d 已经不再受支持", name, desired.SchemaVersion)
			}
		})
		checked++
	}
	if checked == 0 {
		t.Fatal("examples 目录里一份期望状态样例都没有；如果是有意删掉的，请连这个测试一起删")
	}
}
