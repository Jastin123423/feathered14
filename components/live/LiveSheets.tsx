// components/live/LiveSheets.tsx
// Modern translucent bottom sheets for live chat, gift preview, viewer moderation,
// and end-of-broadcast summary (with real R2 recording upload progress).
import React, { useEffect, useRef, useState } from "react";
import { VerifiedBadge } from "../VerifiedBadge";
import {
  formatCompactCount,
  formatDuration,
  getInitials,
  LIVE_GIFT_CATALOG,
  type LiveActiveViewer,
  type LiveComment,
} from "./types";

const SheetShell: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, subtitle, children }) => {
  if (!open) return null;
  return (
    <div
      className="absolute inset-0 z-40 flex flex-col justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        className="live-sheet-enter relative w-full max-h-[76%] bg-[#121318]/95 backdrop-blur-xl rounded-t-3xl border-t border-white/10 flex flex-col shadow-2xl"
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pt-2.5 pb-2 flex flex-col items-center shrink-0">
          <div className="w-10 h-1 rounded-full bg-white/25 mb-2.5" />
          <div className="w-full px-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-[16px] font-bold text-white leading-tight truncate">{title}</h3>
              {subtitle && (
                <p className="text-[12px] text-white/60 mt-0.5 tabular-nums truncate">{subtitle}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center text-white/75 hover:text-white hover:bg-white/10 transition-colors"
              aria-label={`Close ${title}`}
            >
              <i className="fas fa-times text-[16px]" />
            </button>
          </div>
        </div>
        <div className="w-full h-px bg-white/10 shrink-0" />
        {children}
      </div>
    </div>
  );
};

/* ============================================================
   1) Live Chat Bottom Sheet
   ============================================================ */
export const LiveChatSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  comments: LiveComment[];
  draft: string;
  onDraftChange: (v: string) => void;
  onSend: () => void;
  sending: boolean;
  canModerate: boolean;
  currentUserId: number;
  hostId: number;
  isHost: boolean;
  onDeleteComment: (id: number) => void;
  onModerateUser: (targetUserId: number, action: "kick" | "block" | "promote_mod" | "demote_mod") => void;
}> = ({
  open,
  onClose,
  comments,
  draft,
  onDraftChange,
  onSend,
  sending,
  canModerate,
  currentUserId,
  hostId,
  isHost,
  onDeleteComment,
  onModerateUser,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const [hasNewBelow, setHasNewBelow] = useState(false);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    stickRef.current = nearBottom;
    if (nearBottom) setHasNewBelow(false);
  };

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
      setHasNewBelow(false);
    } else {
      setHasNewBelow(true);
    }
  }, [comments.length, open]);

  useEffect(() => {
    if (open) {
      stickRef.current = true;
      setHasNewBelow(false);
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      });
    }
  }, [open]);

  const scrollToLatest = () => {
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    }
    stickRef.current = true;
    setHasNewBelow(false);
  };

  const quickEmojis = ["❤️", "🔥", "👏", "😂", "👍", "😍"];

  return (
    <SheetShell
      open={open}
      onClose={onClose}
      title="Live chat"
      subtitle={`${formatCompactCount(comments.length)} recent messages`}
    >
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5 overscroll-contain"
        >
          {comments.length === 0 ? (
            <div className="py-12 text-center text-white/55 text-[14px]">
              Be the first to say hello in this live stream.
            </div>
          ) : (
            comments.map((c) => {
              const isFollow = c.kind === "follow";
              const canDelete = canModerate || c.user_id === currentUserId;
              const canActOnUser = canModerate && c.user_id !== currentUserId && c.user_id !== hostId;

              return (
                <div
                  key={c.id}
                  className={`flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition-colors ${
                    c.is_host
                      ? "bg-[#1877F2]/14"
                      : c.is_moderator
                        ? "bg-emerald-500/12"
                        : isFollow
                          ? "bg-sky-500/10"
                          : "hover:bg-white/5"
                  }`}
                >
                  {c.user_avatar ? (
                    <img
                      src={c.user_avatar}
                      alt={c.user_name}
                      referrerPolicy="no-referrer"
                      className="w-8 h-8 rounded-full object-cover shrink-0 border border-white/15"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-white/15 text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                      {getInitials(c.user_name)}
                    </div>
                  )}

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap leading-tight">
                      <span
                        className={`text-[13px] font-semibold truncate ${
                          c.is_host
                            ? "text-[#60A5FA]"
                            : c.is_moderator
                              ? "text-[#34D399]"
                              : "text-white/95"
                        }`}
                      >
                        {c.user_name}
                      </span>
                      {c.user_verified && <VerifiedBadge size={13} />}
                      {c.is_host && (
                        <span className="text-[11px] font-semibold text-[#60A5FA]">· Host</span>
                      )}
                      {!c.is_host && c.is_moderator && (
                        <span className="text-[11px] font-semibold text-[#34D399]">· Moderator</span>
                      )}
                    </div>
                    <p
                      className={`text-[14px] leading-snug mt-0.5 break-words ${
                        isFollow ? "text-[#BAE6FD]" : "text-white/90"
                      }`}
                    >
                      {c.text}
                    </p>
                  </div>

                  {(canDelete || canActOnUser) && (
                    <div className="flex items-center gap-0.5 shrink-0">
                      {canActOnUser && isHost && (
                        <button
                          type="button"
                          onClick={() =>
                            onModerateUser(c.user_id, c.is_moderator ? "demote_mod" : "promote_mod")
                          }
                          className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-white/55 hover:text-[#34D399] hover:bg-white/10"
                          title={c.is_moderator ? "Remove moderator" : "Make moderator"}
                          aria-label={c.is_moderator ? "Remove moderator" : "Make moderator"}
                        >
                          <i className="fas fa-shield-alt text-[12px]" />
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => onDeleteComment(c.id)}
                          className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-white/55 hover:text-rose-400 hover:bg-white/10"
                          title="Delete comment"
                          aria-label="Delete comment"
                        >
                          <i className="fas fa-trash-alt text-[12px]" />
                        </button>
                      )}
                      {canActOnUser && (
                        <button
                          type="button"
                          onClick={() => onModerateUser(c.user_id, "kick")}
                          className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-white/55 hover:text-amber-300 hover:bg-white/10"
                          title="Remove viewer"
                          aria-label="Remove viewer"
                        >
                          <i className="fas fa-user-slash text-[12px]" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {hasNewBelow && (
          <button
            type="button"
            onClick={scrollToLatest}
            className="absolute bottom-20 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-full bg-[#1877F2] text-white text-[12px] font-semibold shadow-lg active:scale-95 transition-transform whitespace-nowrap"
          >
            New comments
          </button>
        )}

        <div className="px-4 pt-2 pb-3 border-t border-white/10 bg-[#121318] shrink-0">
          <div className="flex items-center gap-1.5 mb-2 overflow-x-auto no-scrollbar">
            {quickEmojis.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => onDraftChange(`${draft}${em}`)}
                className="min-w-[38px] min-h-[34px] rounded-full bg-white/8 hover:bg-white/15 text-[17px] flex items-center justify-center active:scale-90 transition-transform shrink-0"
                aria-label={`Insert ${em}`}
              >
                {em}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSend();
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              placeholder="Write a comment…"
              maxLength={280}
              className="flex-1 min-w-0 h-11 px-4 rounded-full bg-white/10 text-white placeholder:text-white/50 text-[14px] focus:outline-none focus:ring-2 focus:ring-[#1877F2]"
            />
            <button
              type="submit"
              disabled={!draft.trim() || sending}
              className="min-w-[44px] h-11 px-4 rounded-full bg-[#1877F2] text-white text-[14px] font-semibold disabled:opacity-40 hover:bg-[#166FE5] active:scale-95 transition-all whitespace-nowrap shrink-0"
            >
              Send
            </button>
          </form>
        </div>
      </div>
    </SheetShell>
  );
};

/* ============================================================
   2) Gift Preview Bottom Sheet (cleanly disabled — no wallet yet)
   ============================================================ */
export const LiveGiftSheet: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const [selectedId, setSelectedId] = useState<string>(LIVE_GIFT_CATALOG[0].id);
  const selected = LIVE_GIFT_CATALOG.find((g) => g.id === selectedId) || LIVE_GIFT_CATALOG[0];

  return (
    <SheetShell
      open={open}
      onClose={onClose}
      title="Send a gift"
      subtitle="Gifts are coming soon · Wallet not enabled"
    >
      <div className="px-4 py-4 overflow-y-auto">
        <div className="grid grid-cols-4 gap-2.5">
          {LIVE_GIFT_CATALOG.map((gift) => {
            const isSelected = gift.id === selectedId;
            return (
              <button
                key={gift.id}
                type="button"
                onClick={() => setSelectedId(gift.id)}
                className={`flex flex-col items-center justify-center rounded-2xl p-2.5 bg-gradient-to-b ${gift.accent} transition-all active:scale-95 ${
                  isSelected ? "ring-2 ring-[#1877F2]" : "opacity-85 hover:opacity-100"
                }`}
              >
                <span className="text-[28px] leading-none mb-1.5" aria-hidden="true">
                  {gift.emoji}
                </span>
                <span className="text-[12px] font-semibold text-white truncate max-w-full">
                  {gift.name}
                </span>
                <span className="text-[11px] text-amber-300 tabular-nums mt-0.5">
                  {gift.coins} coins
                </span>
              </button>
            );
          })}
        </div>

        <div className="mt-4 pt-3 border-t border-white/10 flex flex-col gap-2.5">
          <p className="text-[12px] text-white/65 leading-relaxed">
            Virtual gifting is previewed here and will unlock once coins and creator wallets are added to your account. No charges are made.
          </p>
          <button
            type="button"
            disabled
            className="w-full h-11 rounded-full bg-white/10 text-white/50 text-[14px] font-semibold cursor-not-allowed whitespace-nowrap"
          >
            Send {selected.name} · Wallet unavailable
          </button>
        </div>
      </div>
    </SheetShell>
  );
};

/* ============================================================
   3) Active Viewers & Moderation Sheet (Broadcaster / Moderators)
   ============================================================ */
export const LiveViewersSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  viewerCount: number;
  viewers: LiveActiveViewer[];
  isHost: boolean;
  onModerate: (targetUserId: number, action: "kick" | "block" | "promote_mod" | "demote_mod") => void;
}> = ({ open, onClose, viewerCount, viewers, isHost, onModerate }) => (
  <SheetShell
    open={open}
    onClose={onClose}
    title="Active viewers"
    subtitle={`${formatCompactCount(viewerCount)} watching right now`}
  >
    <div className="overflow-y-auto px-4 py-3 space-y-2 max-h-[55vh]">
      {viewers.length === 0 ? (
        <div className="py-10 text-center text-white/55 text-[14px]">
          No viewers have joined yet. Share your live link to invite people.
        </div>
      ) : (
        viewers.map((v) => (
          <div
            key={v.user_id}
            className="flex items-center gap-3 py-2 px-2 rounded-xl hover:bg-white/5 transition-colors"
          >
            {v.avatar ? (
              <img
                src={v.avatar}
                alt={v.name}
                referrerPolicy="no-referrer"
                className="w-10 h-10 rounded-full object-cover border border-white/15 shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-full bg-white/15 text-white text-[13px] font-semibold flex items-center justify-center shrink-0">
                {getInitials(v.name)}
              </div>
            )}

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[14px] font-semibold text-white truncate">{v.name}</span>
                {v.is_verified && <VerifiedBadge size={13} />}
              </div>
              <div className="text-[12px] text-white/55 truncate">
                {v.is_moderator ? "Moderator" : v.username ? `@${v.username}` : "Viewer"}
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {isHost && (
                <button
                  type="button"
                  onClick={() => onModerate(v.user_id, v.is_moderator ? "demote_mod" : "promote_mod")}
                  className={`min-h-[36px] px-2.5 rounded-full text-[12px] font-semibold transition-colors whitespace-nowrap ${
                    v.is_moderator
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-white/10 text-white/80 hover:bg-white/20"
                  }`}
                >
                  {v.is_moderator ? "Remove mod" : "Make mod"}
                </button>
              )}
              <button
                type="button"
                onClick={() => onModerate(v.user_id, "kick")}
                className="min-w-[36px] min-h-[36px] rounded-full bg-white/10 hover:bg-amber-500/25 text-white/80 hover:text-amber-300 flex items-center justify-center transition-colors"
                title="Remove from live"
                aria-label={`Remove ${v.name}`}
              >
                <i className="fas fa-user-slash text-[13px]" />
              </button>
              {isHost && (
                <button
                  type="button"
                  onClick={() => onModerate(v.user_id, "block")}
                  className="min-w-[36px] min-h-[36px] rounded-full bg-white/10 hover:bg-rose-500/25 text-white/80 hover:text-rose-300 flex items-center justify-center transition-colors"
                  title="Block user"
                  aria-label={`Block ${v.name}`}
                >
                  <i className="fas fa-ban text-[13px]" />
                </button>
              )}
            </div>
          </div>
        ))
      )}
    </div>
  </SheetShell>
);

/* ============================================================
   4) Live Ended Summary Sheet (with R2 recording upload status)
   ============================================================ */
export const LiveEndedSummarySheet: React.FC<{
  title: string;
  durationSec: number;
  peakViewers: number;
  likesCount: number;
  commentsCount: number;
  uploadState: "idle" | "uploading" | "saved" | "error";
  uploadError?: string | null;
  recordingUrl?: string | null;
  onShareToFeed?: (recordingUrl: string, title: string) => void;
  sharedToFeed?: boolean;
  onClose: () => void;
}> = ({
  title,
  durationSec,
  peakViewers,
  likesCount,
  commentsCount,
  uploadState,
  uploadError,
  recordingUrl,
  onShareToFeed,
  sharedToFeed,
  onClose,
}) => (
  <div className="absolute inset-0 z-50 bg-[#0A0B0E]/95 backdrop-blur-xl flex flex-col items-center justify-center p-6 text-center">
    <div className="w-14 h-14 rounded-full bg-[#1877F2]/20 flex items-center justify-center text-[#60A5FA] mb-4">
      <i className="fas fa-broadcast-tower text-[22px]" />
    </div>
    <h2 className="text-[24px] font-bold text-white tracking-tight">Live ended</h2>
    {title && <p className="text-[14px] text-white/65 mt-1 max-w-xs truncate">{title}</p>}

    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-7 w-full max-w-md py-4 border-y border-white/10">
      <div>
        <div className="text-[20px] font-bold text-white tabular-nums">
          {formatDuration(durationSec)}
        </div>
        <div className="text-[12px] text-white/55 mt-0.5">Duration</div>
      </div>
      <div>
        <div className="text-[20px] font-bold text-white tabular-nums">
          {formatCompactCount(peakViewers)}
        </div>
        <div className="text-[12px] text-white/55 mt-0.5">Peak viewers</div>
      </div>
      <div>
        <div className="text-[20px] font-bold text-white tabular-nums">
          {formatCompactCount(likesCount)}
        </div>
        <div className="text-[12px] text-white/55 mt-0.5">Reactions</div>
      </div>
      <div>
        <div className="text-[20px] font-bold text-white tabular-nums">
          {formatCompactCount(commentsCount)}
        </div>
        <div className="text-[12px] text-white/55 mt-0.5">Comments</div>
      </div>
    </div>

    <div className="mt-5 w-full max-w-sm">
      {uploadState === "uploading" && (
        <div className="flex items-center justify-center gap-2.5 text-[13px] text-white/80 py-2">
          <i className="fas fa-circle-notch fa-spin text-[#60A5FA]" />
          <span>Saving live recording to cloud storage…</span>
        </div>
      )}
      {uploadState === "saved" && recordingUrl && (
        <div className="space-y-3">
          <div className="text-[13px] text-emerald-300 font-medium">
            <i className="fas fa-check-circle mr-1.5" />
            Recording saved
          </div>
          {onShareToFeed && (
            <button
              type="button"
              disabled={sharedToFeed}
              onClick={() => onShareToFeed(recordingUrl, title)}
              className="w-full h-12 rounded-full bg-[#1877F2] hover:bg-[#166FE5] disabled:bg-emerald-600/40 disabled:text-emerald-200 text-white text-[14px] font-semibold transition-all active:scale-[0.98]"
            >
              {sharedToFeed ? "Shared to feed" : "Share replay to feed"}
            </button>
          )}
        </div>
      )}
      {uploadState === "error" && (
        <p className="text-[13px] text-amber-300">
          {uploadError || "Could not upload recording right now."}
        </p>
      )}
    </div>

    <button
      type="button"
      onClick={onClose}
      className="mt-4 w-full max-w-sm h-12 rounded-full bg-white/12 hover:bg-white/20 text-white text-[14px] font-semibold transition-all active:scale-[0.98]"
    >
      Done
    </button>
  </div>
);
