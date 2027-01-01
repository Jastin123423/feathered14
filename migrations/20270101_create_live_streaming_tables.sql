-- migrations/20270101_create_live_streaming_tables.sql
-- Cloudflare D1 (SQLite) schema for live streaming.
-- Safe to run multiple times (uses IF NOT EXISTS).
-- Also auto-initialized lazily at runtime by functions/utils/_liveSchema.ts.

-- 1) Live broadcast sessions (linked to a normal posts row via post_id)
CREATE TABLE IF NOT EXISTS live_streams (
  id TEXT PRIMARY KEY,
  host_id INTEGER NOT NULL,
  post_id INTEGER,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('live', 'ended')),
  thumbnail_url TEXT,
  recording_url TEXT,
  peak_viewers INTEGER NOT NULL DEFAULT 0,
  likes_count INTEGER NOT NULL DEFAULT 0,
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2) Real active viewers & kicked state (composite PK prevents duplicate counts)
CREATE TABLE IF NOT EXISTS live_viewers (
  stream_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
  is_kicked INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (stream_id, user_id)
);

-- 3) Real-time live chat comments & follow notices (soft-deletable for moderation)
CREATE TABLE IF NOT EXISTS live_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'comment' CHECK(kind IN ('comment', 'follow', 'system', 'gift')),
  is_deleted INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 4) Batched emoji reaction bursts (reduces D1 write amplification)
CREATE TABLE IF NOT EXISTS live_reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  emoji TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 5) Per-stream moderators appointed by the broadcaster
CREATE TABLE IF NOT EXISTS live_moderators (
  stream_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (stream_id, user_id)
);

-- 6) Transient WebRTC signaling relay (star topology: viewer <-> broadcaster)
-- Rows for a stream are cleaned up automatically when the broadcast ends.
CREATE TABLE IF NOT EXISTS live_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id TEXT NOT NULL,
  from_user_id INTEGER NOT NULL,
  to_user_id INTEGER NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('join_request', 'offer', 'answer', 'ice', 'leave')),
  payload TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Performance indexes for polling, active counts, host cleanup, and replays
CREATE INDEX IF NOT EXISTS idx_live_streams_status
  ON live_streams (status, started_at);

CREATE INDEX IF NOT EXISTS idx_live_streams_host_status
  ON live_streams (host_id, status);

CREATE INDEX IF NOT EXISTS idx_live_streams_post_id
  ON live_streams (post_id);

CREATE INDEX IF NOT EXISTS idx_live_viewers_active
  ON live_viewers (stream_id, is_kicked, last_seen);

CREATE INDEX IF NOT EXISTS idx_live_comments_poll
  ON live_comments (stream_id, id);

CREATE INDEX IF NOT EXISTS idx_live_comments_stream_deleted
  ON live_comments (stream_id, is_deleted, id);

CREATE INDEX IF NOT EXISTS idx_live_reactions_poll
  ON live_reactions (stream_id, id);

CREATE INDEX IF NOT EXISTS idx_live_signals_poll
  ON live_signals (stream_id, to_user_id, id);
