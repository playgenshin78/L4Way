-- Account traffic quotas are either unlimited, a lifetime total, or a UTC
-- calendar-month total. Existing non-zero quotas used lifetime semantics.
ALTER TABLE tenant_policies
ADD COLUMN traffic_quota_mode TEXT NOT NULL DEFAULT 'unlimited'
CHECK (traffic_quota_mode IN ('unlimited','lifetime','monthly'));

UPDATE tenant_policies
SET traffic_quota_mode = CASE
    WHEN traffic_quota_bytes > 0 THEN 'lifetime'
    ELSE 'unlimited'
END;
