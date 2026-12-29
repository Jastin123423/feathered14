// utils/engagementTracker.ts
// Lightweight, session-deduplicated engagement & watch-time tracker for
// image posts, video posts, reels, music tracks, and stories.

export type TrackableContentType = "post" | "reel" | "song" | "story";
export type TrackableEventType =
  | "view"
  | "play"
  | "complete"
  | "watch_time"
  | "image_open"
  | "click";

export interface CountryStat {
  code: string;
  views: number;
  pct: number;
}

export interface GenderStat {
  gender: string;
  views: number;
  pct: number;
}

export interface ContentAnalyticsData {
  content_type: TrackableContentType;
  content_id: number;
  content_kind: string;
  total_views: number;
  unique_viewers: number;
  total_plays: number;
  total_completions: number;
  completion_rate: number;
  avg_watch_seconds: number;
  average_view_time: number;
  total_watch_seconds: number;
  total_image_opens: number;
  total_clicks: number;
  total_reactions: number;
  views_with_reactions: number;
  reaction_breakdown: Record<string, number>;
  total_comments: number;
  total_shares: number;
  total_engagements: number;
  total_interactions: number;
  engagement_rate: number;
  top_country: string | null;
  top_country_pct: number;
  male_pct: number;
  female_pct: number;
  other_pct: number;
  unknown_pct: number;
  countries: CountryStat[];
  genders: GenderStat[];
  updated_at?: string;
}

const viewedKeys = new Set<string>();
const imageOpenKeys = new Set<string>();
const completedKeys = new Set<string>();

const toValidId = (id: any): number => {
  const n = Number(id);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

function sendEngagementBeacon(payload: {
  content_type: TrackableContentType;
  content_id: number;
  event_type: TrackableEventType;
  user_id?: number;
  watch_seconds?: number;
  duration_seconds?: number;
  completed?: boolean;
}) {
  if (typeof window === "undefined") return;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (payload.user_id && payload.user_id > 0) {
    headers["x-user-id"] = String(payload.user_id);
  }
  try {
    fetch("/api/analytics/track", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Never disrupt UI
  }
}

/**
 * Track a view impression (deduplicated once per browser session per item).
 */
export function trackContentView(
  contentType: TrackableContentType,
  contentId: number | string,
  userId?: number | string | null
) {
  const id = toValidId(contentId);
  if (!id) return;
  const key = `${contentType}:${id}`;
  if (viewedKeys.has(key)) return;
  viewedKeys.add(key);

  const uid = toValidId(userId);
  sendEngagementBeacon({
    content_type: contentType,
    content_id: id,
    event_type: "view",
    user_id: uid || undefined,
  });
}

/**
 * Track when a user opens an image post in full-screen lightbox (deduplicated per session).
 */
export function trackImageOpen(
  postId: number | string,
  userId?: number | string | null
) {
  const id = toValidId(postId);
  if (!id) return;
  const key = `img:${id}`;
  if (imageOpenKeys.has(key)) return;
  imageOpenKeys.add(key);

  const uid = toValidId(userId);
  sendEngagementBeacon({
    content_type: "post",
    content_id: id,
    event_type: "image_open",
    user_id: uid || undefined,
  });
}

/**
 * Track media watch/listen duration and completion for video posts, reels, songs, and stories.
 */
export function trackMediaWatch(
  contentType: TrackableContentType,
  contentId: number | string,
  userId: number | string | null | undefined,
  watchSeconds: number,
  durationSeconds?: number,
  completed?: boolean
) {
  const id = toValidId(contentId);
  if (!id) return;

  const cleanWatch = Number.isFinite(watchSeconds)
    ? Math.max(0, Math.round(watchSeconds * 10) / 10)
    : 0;
  const cleanDuration =
    durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? Math.round(durationSeconds * 10) / 10
      : 0;

  const isCompleted =
    Boolean(completed) ||
    (cleanDuration > 0 && cleanWatch >= cleanDuration * 0.85);

  if (!isCompleted && cleanWatch < 2) return;

  const completeKey = `${contentType}:${id}`;
  let eventType: TrackableEventType = "watch_time";
  if (isCompleted && !completedKeys.has(completeKey)) {
    completedKeys.add(completeKey);
    eventType = "complete";
  }

  const uid = toValidId(userId);
  sendEngagementBeacon({
    content_type: contentType,
    content_id: id,
    event_type: eventType,
    user_id: uid || undefined,
    watch_seconds: cleanWatch,
    duration_seconds: cleanDuration || undefined,
    completed: isCompleted,
  });
}

/**
 * Fetch owner-only unified engagement analytics for a single item.
 */
export async function fetchContentAnalytics(
  contentType: TrackableContentType,
  contentId: number | string,
  userId: number | string
): Promise<ContentAnalyticsData> {
  const id = toValidId(contentId);
  const uid = toValidId(userId);
  if (!id || !uid) {
    throw new Error("Login required to view insights");
  }

  const res = await fetch(
    `/api/analytics?content_type=${encodeURIComponent(contentType)}&content_id=${encodeURIComponent(String(id))}&user_id=${encodeURIComponent(String(uid))}`,
    {
      headers: {
        "x-user-id": String(uid),
      },
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success || !data?.analytics) {
    throw new Error(data?.error || "Could not load insights");
  }
  return data.analytics as ContentAnalyticsData;
}
