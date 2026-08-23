-- A tunnel template is a reusable, Owner-managed cross-node path.  It is
-- deliberately separate from immutable Cluster Plan revisions: templates do
-- not alter the data plane until a forward is created from one.
CREATE TABLE IF NOT EXISTS tunnel_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    ingress_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE RESTRICT,
    exit_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE RESTRICT,
    listen_address TEXT NOT NULL,
    port_start INTEGER NOT NULL CHECK (port_start BETWEEN 1 AND 65535),
    port_end INTEGER NOT NULL CHECK (port_end BETWEEN 1 AND 65535 AND port_end >= port_start),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    resource_version INTEGER NOT NULL DEFAULT 1 CHECK (resource_version > 0),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (ingress_node_id <> exit_node_id)
);
CREATE INDEX IF NOT EXISTS tunnel_templates_ingress_idx ON tunnel_templates(ingress_node_id,enabled);
CREATE INDEX IF NOT EXISTS tunnel_templates_exit_idx ON tunnel_templates(exit_node_id,enabled);

CREATE TABLE IF NOT EXISTS tunnel_template_tenants (
    tunnel_id TEXT NOT NULL REFERENCES tunnel_templates(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    PRIMARY KEY (tunnel_id,tenant_id)
);
CREATE INDEX IF NOT EXISTS tunnel_template_tenants_tenant_idx ON tunnel_template_tenants(tenant_id,tunnel_id);
