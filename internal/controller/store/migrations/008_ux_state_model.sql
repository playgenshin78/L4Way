-- Separate client-facing access addresses from node-local bind addresses,
-- persist Agent-observed IPv4 facts, and model asynchronous force cleanup as
-- durable work rather than a Forward lifecycle state.
ALTER TABLE nodes ADD COLUMN observed_addresses TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(observed_addresses));
ALTER TABLE nodes ADD COLUMN supported_schema_versions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(supported_schema_versions));

ALTER TABLE tunnel_templates ADD COLUMN access_host TEXT NOT NULL DEFAULT '';
UPDATE tunnel_templates SET access_host=listen_address WHERE access_host='';

ALTER TABLE direct_line_templates ADD COLUMN access_host TEXT NOT NULL DEFAULT '';
UPDATE direct_line_templates SET access_host=listen_address WHERE access_host='';

CREATE TABLE IF NOT EXISTS forward_cleanup_tasks (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES cluster_plans(id) ON DELETE CASCADE,
    forward_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    line_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('force','drain')),
    status TEXT NOT NULL DEFAULT 'publishing' CHECK (status IN ('publishing','pending','completed','failed','abandoned')),
    listen_address TEXT NOT NULL,
    listen_port INTEGER NOT NULL CHECK (listen_port BETWEEN 1 AND 65535),
    protocols TEXT NOT NULL CHECK (json_valid(protocols)),
    resource_version INTEGER NOT NULL CHECK (resource_version > 0),
    last_error TEXT NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME
);
CREATE INDEX IF NOT EXISTS forward_cleanup_tasks_plan_idx ON forward_cleanup_tasks(plan_id,status,created_at);
CREATE INDEX IF NOT EXISTS forward_cleanup_tasks_owner_idx ON forward_cleanup_tasks(user_id,status,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS forward_cleanup_tasks_active_forward_idx
ON forward_cleanup_tasks(plan_id,forward_id) WHERE status IN ('publishing','pending','failed');
CREATE INDEX IF NOT EXISTS forward_cleanup_tasks_reserved_port_idx
ON forward_cleanup_tasks(listen_address,listen_port,status);

CREATE TABLE IF NOT EXISTS forward_cleanup_nodes (
    task_id TEXT NOT NULL REFERENCES forward_cleanup_tasks(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE RESTRICT,
    forward_spec TEXT NOT NULL CHECK (json_valid(forward_spec)),
    target_generation INTEGER CHECK (target_generation IS NULL OR target_generation > 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','retryable_error','permanent_error','abandoned')),
    error_code TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    applied_at DATETIME,
    PRIMARY KEY (task_id,node_id)
);
CREATE INDEX IF NOT EXISTS forward_cleanup_nodes_node_idx ON forward_cleanup_nodes(node_id,status,task_id);
