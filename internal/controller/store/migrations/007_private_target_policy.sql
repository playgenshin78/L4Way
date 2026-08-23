ALTER TABLE tenant_policies
ADD COLUMN allow_private_targets INTEGER NOT NULL DEFAULT 0
CHECK (allow_private_targets IN (0, 1));

-- Preserve existing forwarding behavior during upgrade. New tenants are
-- created with the safer application default (false) unless Owner grants it.
UPDATE tenant_policies SET allow_private_targets = 1;
