// components/live/LiveCommentsOverlay.tsx
// Floating TikTok/Instagram Live style comment stack anchored at bottom-left.
// Auto-hides older messages, keeps newest visible, and opens full chat sheet on tap.
import React, { memo } from "react";
import { VerifiedBadge } from "../VerifiedBadge";
import { getInitials, type LiveComment } from "./types";

type Props = {
  comments: LiveComment[];
  onOpenChat: () => void;
};

export const LiveCommentsOverlay: React.FC<Props> = memo(({ comments, onOpenChat }) => {
  if (!comments.length) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={onOpenChat}
      className="w-full max-w-[min(76vw,340px)] text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded-2xl"
      aria-label="Open live chat"
    >
      <div
        className="flex flex-col gap-1.5 max-h-[216px] overflow-hidden justify-end"
        style={{
          WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 26%, black 100%)",
          maskImage: "linear-gradient(to bottom, transparent 0%, black 26%, black 100%)",
        }}
      >
        {comments.map((c) => {
          const isFollow = c.kind === "follow";
          return (
            <div
              key={c.id}
              className="live-comment-enter flex items-start gap-2 rounded-2xl bg-black/38 backdrop-blur-sm px-2.5 py-1.5 w-fit max-w-full"
            >
              {c.user_avatar ? (
                <img
                  src={c.user_avatar}
                  alt={c.user_name}
                  referrerPolicy="no-referrer"
                  className="w-6 h-6 rounded-full object-cover shrink-0 mt-0.5 border border-white/20"
                />
              ) : (
                <div className="w-6 h-6 rounded-full bg-white/20 text-white text-[10px] font-semibold flex items-center justify-center shrink-0 mt-0.5">
                  {getInitials(c.user_name)}
                </div>
              )}

              <div className="min-w-0 leading-snug text-[13px] break-words">
                <span className="inline-flex items-center gap-1 mr-1.5 align-middle">
                  <span
                    className={`font-semibold ${
                      isFollow
                        ? "text-[#7DD3FC]"
                        : c.is_host
                          ? "text-[#60A5FA]"
                          : c.is_moderator
                            ? "text-[#34D399]"
                            : "text-white/90"
                    }`}
                  >
                    {c.user_name}
                  </span>
                  {c.user_verified && <VerifiedBadge size={12} />}
                  {c.is_host && (
                    <span className="text-[11px] font-semibold text-[#60A5FA]">· Host</span>
                  )}
                  {!c.is_host && c.is_moderator && (
                    <span className="text-[11px] font-semibold text-[#34D399]">· Mod</span>
                  )}
                </span>
                <span className={isFollow ? "text-[#BAE6FD] font-medium" : "text-white/95"}>
                  {c.text}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </button>
  );
});

LiveCommentsOverlay.displayName = "LiveCommentsOverlay";
