// components/live/types.ts

export type LiveReactionEmoji = "❤️" | "👍" | "😂" | "🔥" | "👏";

export const LIVE_REACTIONS: { emoji: LiveReactionEmoji; label: string }[] = [
  { emoji: "❤️", label: "Love" },
  { emoji: "👍", label: "Like" },
  { emoji: "😂", label: "Laugh" },
  { emoji: "🔥", label: "Fire" },
  { emoji: "👏", label: "Clap" },
];

export type LiveStreamSummary = {
  id: string;
  host_id: number;
  post_id?: number | null;
  title: string;
  status: "live" | "ended";
  thumbnail_url?: string | null;
  recording_url?: string | null;
  viewer_count: number;
  peak_viewers: number;
  likes_count: number;
  comments_count?: number;
  started_at: string;
  ended_at?: string | null;
  host_name: string;
  host_username?: string | null;
  host_avatar?: string | null;
  host_verified?: boolean;
  is_host?: boolean;
  is_moderator?: boolean;
  is_following?: boolean;
  is_kicked?: boolean;
};

export type LiveComment = {
  id: number;
  stream_id?: string;
  user_id: number;
  text: string;
  kind: "comment" | "follow" | "system" | "gift";
  user_name: string;
  user_username?: string | null;
  user_avatar?: string | null;
  user_verified?: boolean;
  is_host?: boolean;
  is_moderator?: boolean;
  created_at: string;
  localTs?: number;
};

export type LiveActiveViewer = {
  user_id: number;
  name: string;
  username?: string | null;
  avatar?: string | null;
  is_verified?: boolean;
  is_moderator?: boolean;
  last_seen?: string;
};

export type FloatingHeartItem = {
  id: number;
  emoji: LiveReactionEmoji;
  size: number;
  offsetX: number;
  driftX: number;
  durationMs: number;
  rotation: number;
};

export type GiftPreviewItem = {
  id: string;
  name: string;
  emoji: string;
  coins: number;
  accent: string;
};

// Preview catalog displayed cleanly in the Gift sheet (disabled until wallet/coins exist)
export const LIVE_GIFT_CATALOG: GiftPreviewItem[] = [
  { id: "rose", name: "Rose", emoji: "🌹", coins: 1, accent: "from-rose-500/25 to-pink-500/10" },
  { id: "spark", name: "Spark", emoji: "✨", coins: 5, accent: "from-amber-400/25 to-yellow-500/10" },
  { id: "heart_box", name: "Heart", emoji: "💖", coins: 10, accent: "from-pink-500/25 to-rose-500/10" },
  { id: "applause", name: "Bravo", emoji: "👏", coins: 20, accent: "from-sky-400/25 to-blue-500/10" },
  { id: "crown", name: "Crown", emoji: "👑", coins: 99, accent: "from-amber-500/30 to-orange-500/10" },
  { id: "trophy", name: "Trophy", emoji: "🏆", coins: 199, accent: "from-yellow-400/30 to-amber-500/10" },
  { id: "rocket", name: "Rocket", emoji: "🚀", coins: 500, accent: "from-blue-500/30 to-indigo-500/10" },
  { id: "star", name: "Superstar", emoji: "🌟", coins: 1000, accent: "from-amber-300/30 to-pink-500/10" },
];

export function formatCompactCount(value: number): string {
  const n = Math.max(0, Math.floor(Number(value) || 0));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}K`;
  return String(n);
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (v: number) => (v < 10 ? `0${v}` : String(v));
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

export function getInitials(name?: string | null): string {
  const parts = String(name || "U").trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() || "").join("").slice(0, 2) || "U";
}
