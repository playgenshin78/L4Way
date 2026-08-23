-- Keep the original tunnel_templates table intact for already-created relay
-- paths. Direct lines need no exit node, so they live in their own additive
-- table instead of rebuilding an existing SQLite table.
CREATE TABLE IF NOT EXISTS direct_line_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    ingress_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE RESTRICT,
    listen_address TEXT NOT NULL,
    port_start INTEGER NOT NULL CHECK (port_start BETWEEN 1 AND 65535),
    port_end INTEGER NOT NULL CHECK (port_end BETWEEN 1 AND 65535 AND port_end >= port_start),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    resource_version INTEGER NOT NULL DEFAULT 1 CHECK (resource_version > 0),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS direct_line_templates_ingress_idx ON direct_line_templates(ingress_node_id,enabled);

CREATE TABLE IF NOT EXISTS direct_line_template_tenants (
    line_id TEXT NOT NULL REFERENCES direct_line_templates(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    PRIMARY KEY (line_id,tenant_id)
);
CREATE INDEX IF NOT EXISTS direct_line_template_tenants_tenant_idx ON direct_line_template_tenants(tenant_id,line_id);
