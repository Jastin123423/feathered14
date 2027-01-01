-- Migration: Allow 'ice_restart' in call_signals.type CHECK constraint
-- and add polling index for fast WebRTC call signaling.
-- Safe to run on an existing D1 database; preserves all existing rows.

CREATE TABLE IF NOT EXISTS call_signals_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id TEXT NOT NULL,
  from_user_id INTEGER NOT NULL,
  to_user_id INTEGER NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('offer','answer','ice','hangup','decline','accept','ice_restart')),
  payload TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO call_signals_new (id, call_id, from_user_id, to_user_id, type, payload, created_at)
SELECT id, call_id, from_user_id, to_user_id, type, payload, created_at
FROM call_signals;

DROP TABLE call_signals;

ALTER TABLE call_signals_new RENAME TO call_signals;

CREATE INDEX IF NOT EXISTS idx_call_signals_poll ON call_signals (call_id, to_user_id, id);
CREATE INDEX IF NOT EXISTS idx_calls_callee_status ON calls (callee_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_calls_caller_callee_status ON calls (caller_id, callee_id, status, created_at);
