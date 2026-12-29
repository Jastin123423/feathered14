-- Add dedicated link_preview JSON column to posts table for Facebook-style automatic link previews.
-- Safe to run on Cloudflare D1; the backend also auto-creates this column and falls back cleanly.
ALTER TABLE posts ADD COLUMN link_preview TEXT;
