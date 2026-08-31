ALTER TABLE management_audit_events ADD COLUMN resource_name TEXT NOT NULL DEFAULT '';
UPDATE management_audit_events SET resource_name=resource_id WHERE resource_name='';
CREATE INDEX IF NOT EXISTS management_audit_events_filter_idx
ON management_audit_events(actor_username,action,outcome,created_at DESC,id DESC);
