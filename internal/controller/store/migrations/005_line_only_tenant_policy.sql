-- Lines own all node, public-address and port-allocation decisions. Tenant
-- policies retain only account-wide constraints that apply after a line is
-- selected. Rebuild the SQLite table because DROP COLUMN is not available on
-- every supported SQLite build.
CREATE TABLE tenant_policies_next (
    tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    allowed_protocols TEXT NOT NULL DEFAULT '["tcp","udp"]' CHECK (json_valid(allowed_protocols)),
    max_forwards INTEGER NOT NULL DEFAULT 0 CHECK (max_forwards BETWEEN 0 AND 1000000),
    ingress_rate_limit_bps INTEGER NOT NULL DEFAULT 0 CHECK (ingress_rate_limit_bps >= 0),
    egress_rate_limit_bps INTEGER NOT NULL DEFAULT 0 CHECK (egress_rate_limit_bps >= 0),
    traffic_quota_bytes INTEGER NOT NULL DEFAULT 0 CHECK (traffic_quota_bytes >= 0),
    denied_target_cidrs TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(denied_target_cidrs)),
    resource_version INTEGER NOT NULL DEFAULT 1 CHECK (resource_version > 0),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO tenant_policies_next(
    tenant_id,allowed_protocols,max_forwards,ingress_rate_limit_bps,egress_rate_limit_bps,
    traffic_quota_bytes,denied_target_cidrs,resource_version,created_at,updated_at
)
SELECT tenant_id,allowed_protocols,max_forwards,ingress_rate_limit_bps,egress_rate_limit_bps,
       traffic_quota_bytes,denied_target_cidrs,resource_version,created_at,updated_at
FROM tenant_policies;

DROP TABLE tenant_policies;
ALTER TABLE tenant_policies_next RENAME TO tenant_policies;
