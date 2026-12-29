import React, { useEffect, useState } from "react";
import {
  fetchContentAnalytics,
  type ContentAnalyticsData,
  type TrackableContentType,
} from "../utils/engagementTracker";

interface ContentInsightsModalProps {
  isOpen: boolean;
  onClose: () => void;
  contentType: TrackableContentType;
  contentId: number | string;
  currentUserId: number | string;
  title?: string;
}

const COUNTRY_NAMES: Record<string, string> = {
  TZ: "Tanzania",
  KE: "Kenya",
  UG: "Uganda",
  NG: "Nigeria",
  ZA: "South Africa",
  GH: "Ghana",
  US: "United States",
  GB: "United Kingdom",
  CA: "Canada",
  DE: "Germany",
  FR: "France",
  IN: "India",
  RW: "Rwanda",
  ET: "Ethiopia",
  EG: "Egypt",
  CD: "DR Congo",
  ZM: "Zambia",
  MW: "Malawi",
  BR: "Brazil",
  AU: "Australia",
  XX: "Unknown",
};

const formatCount = (n: number): string => {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
};

const formatDuration = (sec: number): string => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r > 0 ? `${m}m ${r}s` : `${m}m`;
};

const getKindLabel = (type: TrackableContentType, kind?: string): string => {
  if (type === "song") return "Music Insights";
  if (type === "reel") return "Reel Video Insights";
  if (type === "story") {
    if (kind === "story_video") return "Video Story Insights";
    if (kind === "story_image") return "Photo Story Insights";
    return "Story Insights";
  }
  if (kind === "video") return "Video Post Insights";
  if (kind === "image") return "Photo Post Insights";
  return "Post Insights";
};

const getCountryLabel = (code?: string | null): string => {
  if (!code) return "Unknown";
  const upper = code.toUpperCase();
  return COUNTRY_NAMES[upper] ? `${COUNTRY_NAMES[upper]} (${upper})` : upper;
};

const REACTION_EMOJI: Record<string, string> = {
  like: "👍",
  love: "❤️",
  haha: "😂",
  wow: "😮",
  sad: "😢",
  angry: "😡",
  fire: "🔥",
  clap: "👏",
};

export const ContentInsightsModal: React.FC<ContentInsightsModalProps> = ({
  isOpen,
  onClose,
  contentType,
  contentId,
  currentUserId,
  title,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ContentAnalyticsData | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLoading(true);
    setError(null);

    fetchContentAnalytics(contentType, contentId, currentUserId)
      .then((res) => {
        if (!active) return;
        setData(res);
      })
      .catch((err: any) => {
        if (!active) return;
        setError(err?.message || "Failed to load insights");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isOpen, contentType, contentId, currentUserId]);

  if (!isOpen) return null;

  const isAudio = contentType === "song";
  const isTimedMedia =
    contentType === "reel" ||
    contentType === "song" ||
    contentType === "story" ||
    data?.content_kind === "video";
  const isImagePost = contentType === "post" && data?.content_kind === "image";

  const primaryReach = isAudio
    ? Math.max(data?.total_plays || 0, data?.total_views || 0)
    : data?.total_views || 0;

  const reactionEntries = (
    Object.entries(data?.reaction_breakdown || {}) as Array<[string, number]>
  ).sort((a, b) => Number(b[1]) - Number(a[1]));

  return (
    <div
      className="fixed inset-0 z-[260] flex items-center justify-center bg-black/75 p-3 sm:p-4 backdrop-blur-xs animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[540px] max-h-[88vh] overflow-y-auto rounded-2xl bg-[#242526] border border-[#3E4042] shadow-2xl text-[#E4E6EB]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-[#242526]/95 backdrop-blur-xs border-b border-[#3E4042]">
          <div className="min-w-0 pr-3">
            <div className="flex items-center gap-2">
              <i className="fas fa-chart-bar text-[#1877F2] text-lg" />
              <h3 className="text-[17px] font-bold text-[#E4E6EB] truncate">
                {getKindLabel(contentType, data?.content_kind)}
              </h3>
            </div>
            {title && (
              <p className="text-[12.5px] text-[#B0B3B8] truncate mt-0.5">
                {title}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close insights"
            className="w-9 h-9 rounded-full bg-[#3A3B3C] hover:bg-[#4E4F50] flex items-center justify-center text-[#E4E6EB] transition-colors shrink-0"
          >
            <i className="fas fa-times" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-[#B0B3B8]">
              <div className="w-8 h-8 rounded-full border-2 border-[#1877F2] border-t-transparent animate-spin" />
              <span className="text-sm">Loading engagement insights…</span>
            </div>
          ) : error ? (
            <div className="py-8 px-4 rounded-xl bg-[#18191A] border border-red-500/30 text-center">
              <i className="fas fa-exclamation-circle text-red-400 text-2xl mb-2" />
              <p className="text-sm text-[#E4E6EB] font-medium">{error}</p>
            </div>
          ) : data ? (
            <>
              {/* Top KPI Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl bg-[#18191A] border border-[#3E4042]/70 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-[#B0B3B8] font-semibold">
                    {isAudio ? "Total Plays" : "Total Views"}
                  </div>
                  <div className="text-xl font-bold text-white mt-1">
                    {formatCount(primaryReach)}
                  </div>
                </div>

                <div className="rounded-xl bg-[#18191A] border border-[#3E4042]/70 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-[#B0B3B8] font-semibold">
                    {isAudio ? "Listeners" : "Unique Viewers"}
                  </div>
                  <div className="text-xl font-bold text-white mt-1">
                    {formatCount(data.unique_viewers)}
                  </div>
                </div>

                <div className="rounded-xl bg-[#18191A] border border-[#3E4042]/70 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-[#B0B3B8] font-semibold">
                    Engagements
                  </div>
                  <div className="text-xl font-bold text-[#4599FF] mt-1">
                    {formatCount(data.total_engagements)}
                  </div>
                </div>

                <div className="rounded-xl bg-[#18191A] border border-[#3E4042]/70 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-[#B0B3B8] font-semibold">
                    Eng. Rate
                  </div>
                  <div className="text-xl font-bold text-[#45BD62] mt-1">
                    {data.engagement_rate.toFixed(1)}%
                  </div>
                </div>
              </div>

              {/* Engagement Actions Breakdown */}
              <div className="rounded-xl bg-[#18191A] border border-[#3E4042]/70 p-4">
                <div className="text-[13px] font-semibold text-[#E4E6EB] mb-3 flex items-center gap-2">
                  <i className="fas fa-bolt text-[#1877F2]" />
                  <span>Engagement Breakdown</span>
                </div>

                <div className="grid grid-cols-3 gap-2.5 text-center">
                  <div className="rounded-lg bg-[#242526] p-2.5">
                    <div className="text-lg font-bold text-white">
                      {formatCount(data.total_reactions)}
                    </div>
                    <div className="text-[11.5px] text-[#B0B3B8]">Reactions</div>
                  </div>
                  <div className="rounded-lg bg-[#242526] p-2.5">
                    <div className="text-lg font-bold text-white">
                      {formatCount(data.total_comments)}
                    </div>
                    <div className="text-[11.5px] text-[#B0B3B8]">Comments</div>
                  </div>
                  <div className="rounded-lg bg-[#242526] p-2.5">
                    <div className="text-lg font-bold text-white">
                      {formatCount(data.total_shares)}
                    </div>
                    <div className="text-[11.5px] text-[#B0B3B8]">Shares</div>
                  </div>
                </div>

                {/* Reaction breakdown pills if present */}
                {reactionEntries.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-3 pt-3 border-t border-[#3E4042]/60">
                    {reactionEntries.map(([key, count]) => (
                      <div
                        key={key}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#242526] text-[12px] text-[#E4E6EB]"
                      >
                        <span>{REACTION_EMOJI[key] || "👍"}</span>
                        <span className="capitalize text-[#B0B3B8]">{key}</span>
                        <span className="font-semibold text-white">
                          {formatCount(count)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Media-specific retention / interaction metrics */}
                {(isTimedMedia || isImagePost) && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mt-3 pt-3 border-t border-[#3E4042]/60">
                    {isImagePost && (
                      <div className="rounded-lg bg-[#242526] p-2.5">
                        <div className="text-[11px] text-[#B0B3B8]">Photo Opens</div>
                        <div className="text-base font-bold text-white mt-0.5">
                          {formatCount(data.total_image_opens)}
                        </div>
                      </div>
                    )}

                    {isTimedMedia && (
                      <>
                        <div className="rounded-lg bg-[#242526] p-2.5">
                          <div className="text-[11px] text-[#B0B3B8]">
                            {isAudio ? "Avg Listen Time" : "Avg Watch Time"}
                          </div>
                          <div className="text-base font-bold text-white mt-0.5">
                            {formatDuration(data.avg_watch_seconds)}
                          </div>
                        </div>
                        <div className="rounded-lg bg-[#242526] p-2.5">
                          <div className="text-[11px] text-[#B0B3B8]">
                            Completion Rate
                          </div>
                          <div className="text-base font-bold text-[#4599FF] mt-0.5">
                            {data.completion_rate.toFixed(1)}%
                          </div>
                        </div>
                        <div className="rounded-lg bg-[#242526] p-2.5">
                          <div className="text-[11px] text-[#B0B3B8]">
                            Completions
                          </div>
                          <div className="text-base font-bold text-white mt-0.5">
                            {formatCount(data.total_completions)}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Audience Countries */}
              <div className="rounded-xl bg-[#18191A] border border-[#3E4042]/70 p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="text-[13px] font-semibold text-[#E4E6EB] flex items-center gap-2">
                    <i className="fas fa-globe-africa text-[#1877F2]" />
                    <span>Top Countries</span>
                  </div>
                  {data.top_country && (
                    <span className="text-[12px] text-[#4599FF] font-semibold">
                      Top: {getCountryLabel(data.top_country)} ({data.top_country_pct.toFixed(1)}%)
                    </span>
                  )}
                </div>

                {data.countries && data.countries.length > 0 ? (
                  <div className="space-y-2.5">
                    {data.countries.slice(0, 6).map((c) => (
                      <div key={c.code}>
                        <div className="flex justify-between text-[12.5px] mb-1">
                          <span className="text-[#E4E6EB] font-medium">
                            {getCountryLabel(c.code)}
                          </span>
                          <span className="text-[#B0B3B8]">
                            {formatCount(c.views)} ({c.pct.toFixed(1)}%)
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-[#3A3B3C] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#1877F2]"
                            style={{ width: `${Math.min(100, Math.max(2, c.pct))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12.5px] text-[#B0B3B8]">
                    Country insights will appear as viewers interact with this content.
                  </p>
                )}
              </div>

              {/* Audience Gender */}
              <div className="rounded-xl bg-[#18191A] border border-[#3E4042]/70 p-4">
                <div className="text-[13px] font-semibold text-[#E4E6EB] mb-3 flex items-center gap-2">
                  <i className="fas fa-users text-[#1877F2]" />
                  <span>Audience Gender</span>
                </div>

                <div className="space-y-2.5">
                  {[
                    { label: "Male", pct: data.male_pct, color: "bg-[#1877F2]" },
                    { label: "Female", pct: data.female_pct, color: "bg-[#F3425F]" },
                    { label: "Other", pct: data.other_pct, color: "bg-[#AB47BC]" },
                    { label: "Unknown", pct: data.unknown_pct, color: "bg-[#65676B]" },
                  ]
                    .filter((g) => g.pct > 0 || g.label === "Male" || g.label === "Female")
                    .map((g) => (
                      <div key={g.label}>
                        <div className="flex justify-between text-[12.5px] mb-1">
                          <span className="text-[#E4E6EB] font-medium">{g.label}</span>
                          <span className="text-[#B0B3B8]">{g.pct.toFixed(1)}%</span>
                        </div>
                        <div className="h-2 rounded-full bg-[#3A3B3C] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${g.color}`}
                            style={{ width: `${Math.min(100, g.pct)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
