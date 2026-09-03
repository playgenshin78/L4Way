-- 运行期可改的 Controller 设置。
--
-- 这些值原来只存在于 systemd 的 env 文件里，改一次就得重跑安装器：
-- 装完 Controller 想先配置、过几天再接节点，在旧模型下是做不到的。
-- 启动时如果这张表是空的，会用命令行/环境变量里的值播种一次；
-- 之后以这张表为准。
--
-- 做成 key/value 而不是定宽列：以后加一项设置不该再来一次迁移。
CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 64),
    value TEXT NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 节点确认过的接入地址。改地址时要知道哪些机器已经收到新值、哪些还停在旧值上，
-- 否则"改完了"只是控制面自己的一厢情愿。
CREATE TABLE IF NOT EXISTS node_contact_addresses (
    node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    acknowledged_ip TEXT NOT NULL DEFAULT '',
    acknowledged_enroll_port INTEGER NOT NULL DEFAULT 0,
    acknowledged_control_port INTEGER NOT NULL DEFAULT 0,
    acknowledged_at DATETIME
);
