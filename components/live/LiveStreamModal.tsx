// components/live/LiveStreamModal.tsx
// Full-screen TikTok / Instagram / Facebook Live viewer and broadcaster experience.
// Reuses existing Cloudflare Pages D1 backend (/api/live/*), R2 upload (/api/upload),
// user_follows, user_blocks, VerifiedBadge, and direct-first WebRTC + Cloudflare TURN helpers.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "../../types";
import { resolveApiUrl } from "../../utils/api";
import {
  fetchRTCConfiguration,
  fetchTurnRTCConfiguration,
  getCallMediaStream,
} from "../../utils/webrtcHelpers";
import {
  applyPreferredVideoCodecs,
  optimizeOpusSdp,
} from "../../utils/adaptiveCallQuality";
import { VerifiedBadge } from "../VerifiedBadge";
import { LiveCommentsOverlay } from "./LiveCommentsOverlay";
import { LiveFloatingHearts } from "./LiveFloatingHearts";
import {
  LiveChatSheet,
  LiveEndedSummarySheet,
  LiveGiftSheet,
  LiveViewersSheet,
} from "./LiveSheets";
import {
  formatCompactCount,
  formatDuration,
  getInitials,
  LIVE_REACTIONS,
  type FloatingHeartItem,
  type LiveActiveViewer,
  type LiveComment,
  type LiveReactionEmoji,
  type LiveStreamSummary,
} from "./types";

type Props = {
  open: boolean;
  mode: "broadcast" | "watch";
  streamId?: string | null;
  initialStream?: LiveStreamSummary | null;
  currentUser: User;
  onClose: () => void;
  onProfileClick?: (id: number) => void;
  onFollowChange?: (hostId: number, following: boolean) => void;
  onShareReplayToFeed?: (recordingUrl: string, title: string) => Promise<void> | void;
  onStreamEnded?: () => void;
};

type Phase = "setup" | "starting" | "connecting" | "live" | "kicked" | "ended" | "error";

const LIVE_STYLES = `
@keyframes live-heart-float {
  0% {
    opacity: 0;
    transform: translate3d(var(--live-offset-x, 0px), 8px, 0) scale(0.55) rotate(0deg);
  }
  12% {
    opacity: 1;
    transform: translate3d(var(--live-offset-x, 0px), -20px, 0) scale(1.08) rotate(calc(var(--live-rot, 0deg) * 0.35));
  }
  70% {
    opacity: 0.92;
  }
  100% {
    opacity: 0;
    transform: translate3d(calc(var(--live-offset-x, 0px) + var(--live-drift-x, 0px)), -260px, 0) scale(0.86) rotate(var(--live-rot, 0deg));
  }
}
@keyframes live-comment-enter {
  0% {
    opacity: 0;
    transform: translate3d(0, 12px, 0) scale(0.98);
  }
  100% {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
}
@keyframes live-sheet-enter {
  0% {
    transform: translate3d(0, 28px, 0);
    opacity: 0.6;
  }
  100% {
    transform: translate3d(0, 0, 0);
    opacity: 1;
  }
}
.live-heart-float {
  animation-name: live-heart-float;
  animation-timing-function: cubic-bezier(0.22, 0.61, 0.36, 1);
  animation-fill-mode: forwards;
}
.live-comment-enter {
  animation: live-comment-enter 220ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.live-sheet-enter {
  animation: live-sheet-enter 240ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
.live-safe-top {
  padding-top: max(12px, env(safe-area-inset-top, 0px));
}
.live-safe-bottom {
  padding-bottom: max(12px, env(safe-area-inset-bottom, 0px));
}
.no-scrollbar::-webkit-scrollbar {
  display: none;
}
.no-scrollbar {
  -ms-overflow-style: none;
  scrollbar-width: none;
}
@media (prefers-reduced-motion: reduce) {
  .live-heart-float,
  .live-comment-enter,
  .live-sheet-enter {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
  }
}
`;

const MAX_HEARTS = 18;
const MAX_CHAT_HISTORY = 160;
const OVERLAY_WINDOW_MS = 16_000;
const OVERLAY_MAX = 6;
const BROADCAST_VIDEO_BITRATE = 420_000;
const BROADCAST_VIDEO_FPS = 24;

function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  const candidates = [
    "video/webm;codecs=vp8,opus",
    "video/webm;codecs=vp9,opus",
    "video/webm",
    "video/mp4",
  ];
  return candidates.find((c) => MediaRecorder.isTypeSupported(c));
}

function getSafeUserAvatar(user?: User | null): string | null {
  if (!user) return null;
  const anyUser = user as any;
  const url = anyUser.profile_image_url || anyUser.avatar || anyUser.profileImage || "";
  return typeof url === "string" && url.trim() ? url.trim() : null;
}

function safeTimestampMs(raw?: string | null): number {
  if (!raw) return Date.now();
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : Date.now();
}

// Accepts flat ({ type, sdp }) or wrapped ({ sdp: { type, sdp } }) descriptions
// and lowercases Android-style uppercase SDP types ("OFFER" / "ANSWER").
function normalizeSdpInit(payload: any, fallbackType: RTCSdpType): RTCSessionDescriptionInit | null {
  if (!payload || typeof payload !== "object") return null;
  const candidate =
    payload.sdp && typeof payload.sdp === "object" ? payload.sdp : payload;
  const sdp = typeof candidate?.sdp === "string" ? candidate.sdp : "";
  if (!sdp) return null;
  const rawType = String(candidate?.type || payload?.type || fallbackType).toLowerCase();
  const type: RTCSdpType =
    rawType === "offer" || rawType === "answer" || rawType === "pranswer" || rawType === "rollback"
      ? (rawType as RTCSdpType)
      : fallbackType;
  return { type, sdp };
}

// Accepts standard WebRTC ICE JSON as well as native field aliases (sdp / sdpMLineIndex).
function normalizeIceInit(payload: any): RTCIceCandidateInit | null {
  if (!payload || typeof payload !== "object") return null;
  const candidate =
    typeof payload.candidate === "string"
      ? payload.candidate
      : typeof payload.sdp === "string"
        ? payload.sdp
        : "";
  if (!candidate) return null;
  const sdpMid = typeof payload.sdpMid === "string" ? payload.sdpMid : null;
  const rawIdx = payload.sdpMLineIndex;
  const sdpMLineIndex =
    typeof rawIdx === "number" && Number.isFinite(rawIdx) ? rawIdx : null;
  return { candidate, sdpMid, sdpMLineIndex };
}

export const LiveStreamModal: React.FC<Props> = ({
  open,
  mode,
  streamId: propStreamId,
  initialStream,
  currentUser,
  onClose,
  onProfileClick,
  onFollowChange,
  onShareReplayToFeed,
  onStreamEnded,
}) => {
  const meId = Number(currentUser?.id) || 0;
  const isHostMode = mode === "broadcast";

  const [phase, setPhase] = useState<Phase>(isHostMode ? "setup" : "connecting");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [streamId, setStreamId] = useState<string | null>(propStreamId || initialStream?.id || null);
  const [stream, setStream] = useState<LiveStreamSummary | null>(initialStream || null);
  const [titleInput, setTitleInput] = useState<string>("");

  // Live metrics & status
  const [viewerCount, setViewerCount] = useState<number>(initialStream?.viewer_count || 0);
  const [peakViewers, setPeakViewers] = useState<number>(initialStream?.peak_viewers || 0);
  const [likesCount, setLikesCount] = useState<number>(initialStream?.likes_count || 0);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [isFollowing, setIsFollowing] = useState<boolean>(Boolean(initialStream?.is_following));
  const [followBusy, setFollowBusy] = useState(false);
  const [isModerator, setIsModerator] = useState<boolean>(isHostMode || Boolean(initialStream?.is_moderator));
  const [activeViewers, setActiveViewers] = useState<LiveActiveViewer[]>([]);

  // Media controls
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [remoteUnmuted, setRemoteUnmuted] = useState(true);
  const [needsPlayTap, setNeedsPlayTap] = useState(false);
  const [hasRemoteStream, setHasRemoteStream] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [connStatus, setConnStatus] = useState<"idle" | "direct" | "relay" | "reconnecting">("idle");

  // Chat, hearts, sheets
  const [comments, setComments] = useState<LiveComment[]>([]);
  const [overlayTick, setOverlayTick] = useState<number>(() => Date.now());
  const [draft, setDraft] = useState("");
  const [sendingComment, setSendingComment] = useState(false);
  const [hearts, setHearts] = useState<FloatingHeartItem[]>([]);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showChatSheet, setShowChatSheet] = useState(false);
  const [showGiftSheet, setShowGiftSheet] = useState(false);
  const [showViewersSheet, setShowViewersSheet] = useState(false);
  const [keyboardOffset, setKeyboardOffset] = useState(0);

  // Recording / end summary
  const [uploadState, setUploadState] = useState<"idle" | "uploading" | "saved" | "error">("idle");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const [sharedToFeed, setSharedToFeed] = useState(false);
  const [endedSummary, setEndedSummary] = useState<{
    title: string;
    durationSec: number;
    peakViewers: number;
    likesCount: number;
    commentsCount: number;
  } | null>(null);

  // Refs for stable callbacks & zero stale closures
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const ambientVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const streamIdRef = useRef<string | null>(streamId);
  const hostIdRef = useRef<number>(initialStream?.host_id || (isHostMode ? meId : 0));
  const phaseRef = useRef<Phase>(phase);
  const startedAtMsRef = useRef<number>(0);

  // WebRTC star mesh refs
  const hostPeersRef = useRef<Map<number, RTCPeerConnection>>(new Map());
  const hostIceQueuesRef = useRef<Map<number, RTCIceCandidateInit[]>>(new Map());
  const hostTurnEscalatedRef = useRef<Set<number>>(new Set());
  const viewerPeerRef = useRef<RTCPeerConnection | null>(null);
  const viewerIceQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const viewerTurnEscalatedRef = useRef(false);
  const joinSentRef = useRef(false);

  // Recording refs
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  // Sync cursors & reaction batching
  const commentCursorRef = useRef(0);
  const reactionCursorRef = useRef(0);
  const signalCursorRef = useRef(0);
  const syncInFlightRef = useRef(false);
  const heartIdRef = useRef(1);
  const pendingReactionsRef = useRef<Record<string, number>>({});
  const reactionFlushTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef(0);
  const endingRef = useRef(false);

  useEffect(() => {
    streamIdRef.current = streamId;
  }, [streamId]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setToast(null);
    }, 2400);
  }, []);

  const authHeaders = useCallback(
    (json = false): Record<string, string> => {
      const h: Record<string, string> = { Accept: "application/json" };
      if (meId > 0) h["x-user-id"] = String(meId);
      if (json) h["Content-Type"] = "application/json";
      return h;
    },
    [meId]
  );

  // Close all peer connections and stop local/remote media tracks immediately
  const cleanupAllPeersAndMedia = useCallback((keepLocalStream = false) => {
    hostPeersRef.current.forEach((pc) => {
      try {
        pc.onicecandidate = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch {}
    });
    hostPeersRef.current.clear();
    hostIceQueuesRef.current.clear();
    hostTurnEscalatedRef.current.clear();

    if (viewerPeerRef.current) {
      try {
        viewerPeerRef.current.onicecandidate = null;
        viewerPeerRef.current.ontrack = null;
        viewerPeerRef.current.onconnectionstatechange = null;
        viewerPeerRef.current.close();
      } catch {}
      viewerPeerRef.current = null;
    }
    viewerIceQueueRef.current = [];
    viewerTurnEscalatedRef.current = false;
    joinSentRef.current = false;

    if (remoteStreamRef.current) {
      remoteStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      remoteStreamRef.current = null;
    }

    if (!keepLocalStream && localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      localStreamRef.current = null;
    }

    if (localVideoRef.current && !keepLocalStream) {
      localVideoRef.current.srcObject = null;
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    if (ambientVideoRef.current && !keepLocalStream) {
      ambientVideoRef.current.srcObject = null;
    }
  }, []);

  // Spawn compositor-only floating reaction emojis (capped at MAX_HEARTS)
  const spawnHearts = useCallback((emoji: LiveReactionEmoji, count = 1) => {
    const burst = Math.min(5, Math.max(1, count));
    const items: FloatingHeartItem[] = [];
    for (let i = 0; i < burst; i++) {
      const id = heartIdRef.current++;
      items.push({
        id,
        emoji,
        size: 24 + Math.round(Math.random() * 14),
        offsetX: Math.round((Math.random() - 0.5) * 34),
        driftX: Math.round((Math.random() - 0.5) * 56),
        durationMs: 2100 + Math.round(Math.random() * 900),
        rotation: Math.round((Math.random() - 0.5) * 32),
      });
    }

    setHearts((prev) => {
      const next = [...prev, ...items];
      return next.length > MAX_HEARTS ? next.slice(next.length - MAX_HEARTS) : next;
    });

    const maxDuration = Math.max(...items.map((x) => x.durationMs)) + 160;
    const ids = new Set(items.map((x) => x.id));
    window.setTimeout(() => {
      if (!mountedRef.current) return;
      setHearts((prev) => prev.filter((h) => !ids.has(h.id)));
    }, maxDuration);
  }, []);

  // Send WebRTC signaling message
  const postSignal = useCallback(
    async (toUserId: number, type: "join_request" | "offer" | "answer" | "ice" | "leave", payload: any = null) => {
      const sid = streamIdRef.current;
      if (!sid || !meId || !toUserId) return;
      try {
        await fetch(resolveApiUrl(`/api/live/${encodeURIComponent(sid)}/signal`), {
          method: "POST",
          headers: authHeaders(true),
          body: JSON.stringify({ to_user_id: toUserId, type, payload }),
        });
      } catch {}
    },
    [authHeaders, meId]
  );

  // Flush batched reactions to backend (reduces requests on bursts & weak networks)
  const flushReactions = useCallback(async () => {
    reactionFlushTimerRef.current = null;
    const sid = streamIdRef.current;
    if (!sid || !meId) {
      pendingReactionsRef.current = {};
      return;
    }
    const entries = Object.entries(pendingReactionsRef.current)
      .map(([emoji, val]) => [emoji, Number(val) || 0] as const)
      .filter(([, c]) => c > 0);
    if (!entries.length) return;
    pendingReactionsRef.current = {};

    for (const [emoji, rawCount] of entries) {
      const count = Math.min(25, Math.max(1, Math.floor(rawCount)));
      try {
        await fetch(resolveApiUrl(`/api/live/${encodeURIComponent(sid)}/react`), {
          method: "POST",
          headers: authHeaders(true),
          body: JSON.stringify({ emoji, count }),
        });
      } catch {}
    }
  }, [authHeaders, meId]);

  const sendReaction = useCallback(
    (emoji: LiveReactionEmoji) => {
      spawnHearts(emoji, 1);
      setLikesCount((c) => c + 1);
      if (!meId) return;
      pendingReactionsRef.current[emoji] = (pendingReactionsRef.current[emoji] || 0) + 1;
      if (reactionFlushTimerRef.current === null) {
        reactionFlushTimerRef.current = window.setTimeout(flushReactions, 1200);
      }
    },
    [flushReactions, meId, spawnHearts]
  );

  // Gently cap outgoing video bitrate per viewer on the broadcaster side
  const applyBroadcastBitrateCap = useCallback(async (pc: RTCPeerConnection) => {
    try {
      const sender = pc.getSenders().find((s) => s.track?.kind === "video");
      if (!sender || typeof sender.getParameters !== "function") return;
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      for (const enc of params.encodings) {
        enc.maxBitrate = BROADCAST_VIDEO_BITRATE;
        enc.maxFramerate = BROADCAST_VIDEO_FPS;
      }
      await sender.setParameters(params);
    } catch {}
  }, []);

  // Broadcaster: create/replace peer connection for one viewer & send offer
  const createHostOfferForViewer = useCallback(
    async (viewerId: number, useTurn = false) => {
      const localStream = localStreamRef.current;
      const sid = streamIdRef.current;
      if (!localStream || !sid || !viewerId || viewerId === meId) return;

      const existing = hostPeersRef.current.get(viewerId);
      if (existing) {
        try {
          existing.onicecandidate = null;
          existing.onconnectionstatechange = null;
          existing.close();
        } catch {}
        hostPeersRef.current.delete(viewerId);
      }
      hostIceQueuesRef.current.set(viewerId, []);

      const rtcRes = useTurn
        ? await fetchTurnRTCConfiguration({
            userId: meId,
            callId: `live-${sid}-${viewerId}`,
            callMode: "video",
          })
        : await fetchRTCConfiguration();

      if (!mountedRef.current || phaseRef.current !== "live") return;

      const pc = new RTCPeerConnection(rtcRes.config);
      hostPeersRef.current.set(viewerId, pc);
      if (useTurn && rtcRes.hasTurn) {
        hostTurnEscalatedRef.current.add(viewerId);
      }

      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }
      applyPreferredVideoCodecs(pc);

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          postSignal(viewerId, "ice", ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate);
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" && !hostTurnEscalatedRef.current.has(viewerId)) {
          hostTurnEscalatedRef.current.add(viewerId);
          createHostOfferForViewer(viewerId, true);
        } else if (pc.connectionState === "closed") {
          hostPeersRef.current.delete(viewerId);
        }
      };

      try {
        const offer = await pc.createOffer({
          offerToReceiveAudio: false,
          offerToReceiveVideo: false,
        });
        const optimizedSdp = optimizeOpusSdp(offer.sdp || "", "balanced");
        await pc.setLocalDescription({ type: offer.type, sdp: optimizedSdp });
        await applyBroadcastBitrateCap(pc);
        await postSignal(viewerId, "offer", {
          sdp: pc.localDescription?.toJSON ? pc.localDescription.toJSON() : pc.localDescription,
          escalate_turn: useTurn && rtcRes.hasTurn,
        });
      } catch {}
    },
    [applyBroadcastBitrateCap, meId, postSignal]
  );

  // Viewer: handle incoming offer from broadcaster
  const handleViewerOffer = useCallback(
    async (fromHostId: number, payload: any) => {
      const sid = streamIdRef.current;
      const remoteDesc = normalizeSdpInit(payload, "offer");
      if (!sid || !remoteDesc) return;

      const wantsTurn = Boolean(payload?.escalate_turn) || viewerTurnEscalatedRef.current;
      if (payload?.escalate_turn) viewerTurnEscalatedRef.current = true;

      if (viewerPeerRef.current) {
        try {
          viewerPeerRef.current.onicecandidate = null;
          viewerPeerRef.current.ontrack = null;
          viewerPeerRef.current.onconnectionstatechange = null;
          viewerPeerRef.current.close();
        } catch {}
        viewerPeerRef.current = null;
      }

      const rtcRes = wantsTurn
        ? await fetchTurnRTCConfiguration({
            userId: meId,
            callId: `live-${sid}-${meId}`,
            callMode: "video",
          })
        : await fetchRTCConfiguration();

      if (!mountedRef.current || phaseRef.current === "ended" || phaseRef.current === "kicked") {
        return;
      }

      const pc = new RTCPeerConnection(rtcRes.config);
      viewerPeerRef.current = pc;

      const incomingStream = new MediaStream();
      remoteStreamRef.current = incomingStream;

      pc.ontrack = (ev) => {
        if (ev.streams && ev.streams[0]) {
          remoteStreamRef.current = ev.streams[0];
        } else {
          incomingStream.addTrack(ev.track);
        }
        const activeStream = remoteStreamRef.current;
        if (remoteVideoRef.current && activeStream) {
          remoteVideoRef.current.srcObject = activeStream;
          remoteVideoRef.current.muted = !remoteUnmuted;
          remoteVideoRef.current
            .play()
            .then(() => {
              if (mountedRef.current) {
                setNeedsPlayTap(false);
                setHasRemoteStream(true);
                setVideoReady(true);
              }
            })
            .catch(() => {
              if (remoteVideoRef.current) {
                remoteVideoRef.current.muted = true;
                setRemoteUnmuted(false);
                remoteVideoRef.current.play().catch(() => {});
                setNeedsPlayTap(true);
                setHasRemoteStream(true);
                setVideoReady(true);
              }
            });
        }
        if (ambientVideoRef.current && activeStream) {
          ambientVideoRef.current.srcObject = activeStream;
          ambientVideoRef.current.play().catch(() => {});
        }
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          postSignal(fromHostId, "ice", ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate);
        }
      };

      pc.onconnectionstatechange = () => {
        if (!mountedRef.current) return;
        const st = pc.connectionState;
        if (st === "connected") {
          setConnStatus(wantsTurn && rtcRes.hasTurn ? "relay" : "direct");
          setPhase("live");
        } else if (st === "disconnected") {
          setConnStatus("reconnecting");
        } else if (st === "failed" && !viewerTurnEscalatedRef.current) {
          viewerTurnEscalatedRef.current = true;
          setConnStatus("reconnecting");
          postSignal(fromHostId, "join_request", { reason: "turn_retry" });
        }
      };

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(remoteDesc));
        const queued = viewerIceQueueRef.current.splice(0);
        for (const cand of queued) {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        const answer = await pc.createAnswer();
        const optimizedSdp = optimizeOpusSdp(answer.sdp || "", "auto");
        await pc.setLocalDescription({ type: answer.type, sdp: optimizedSdp });
        await postSignal(fromHostId, "answer", pc.localDescription?.toJSON ? pc.localDescription.toJSON() : pc.localDescription);
      } catch {
        setConnStatus("reconnecting");
      }
    },
    [meId, postSignal, remoteUnmuted]
  );

  // Process incoming WebRTC signals from unified sync response
  const handleSignals = useCallback(
    async (signals: any[]) => {
      for (const sig of signals) {
        const fromId = Number(sig.from_user_id) || 0;
        const type = String(sig.type || "");
        const payload = sig.payload;
        if (!fromId) continue;

        if (isHostMode) {
          if (type === "join_request") {
            const retryTurn = payload?.reason === "turn_retry" || hostTurnEscalatedRef.current.has(fromId);
            await createHostOfferForViewer(fromId, retryTurn);
          } else if (type === "answer") {
            const remoteAnswer = normalizeSdpInit(payload, "answer");
            const pc = hostPeersRef.current.get(fromId);
            if (remoteAnswer && pc && pc.signalingState === "have-local-offer") {
              await pc.setRemoteDescription(new RTCSessionDescription(remoteAnswer)).catch(() => {});
              const q = hostIceQueuesRef.current.get(fromId) || [];
              hostIceQueuesRef.current.set(fromId, []);
              for (const c of q) {
                await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
              }
            }
          } else if (type === "ice") {
            const iceInit = normalizeIceInit(payload);
            const pc = hostPeersRef.current.get(fromId);
            if (iceInit) {
              if (pc && pc.remoteDescription) {
                await pc.addIceCandidate(new RTCIceCandidate(iceInit)).catch(() => {});
              } else {
                const q = hostIceQueuesRef.current.get(fromId) || [];
                if (q.length < 40) q.push(iceInit);
                hostIceQueuesRef.current.set(fromId, q);
              }
            }
          } else if (type === "leave") {
            const pc = hostPeersRef.current.get(fromId);
            if (pc) {
              try {
                pc.close();
              } catch {}
              hostPeersRef.current.delete(fromId);
            }
            hostIceQueuesRef.current.delete(fromId);
          }
        } else {
          if (type === "offer") {
            await handleViewerOffer(fromId, payload);
          } else if (type === "ice") {
            const iceInit = normalizeIceInit(payload);
            if (iceInit) {
              const pc = viewerPeerRef.current;
              if (pc && pc.remoteDescription) {
                await pc.addIceCandidate(new RTCIceCandidate(iceInit)).catch(() => {});
              } else if (viewerIceQueueRef.current.length < 40) {
                viewerIceQueueRef.current.push(iceInit);
              }
            }
          }
        }
      }
    },
    [createHostOfferForViewer, handleViewerOffer, isHostMode]
  );

  // Unified foreground sync poller (1 lightweight request every 1.8s)
  const runSync = useCallback(async () => {
    const sid = streamIdRef.current;
    if (!sid || syncInFlightRef.current) return;
    if (phaseRef.current === "ended" || phaseRef.current === "kicked" || phaseRef.current === "setup" || phaseRef.current === "error") {
      return;
    }

    syncInFlightRef.current = true;
    try {
      const qs = new URLSearchParams({
        afterCommentId: String(commentCursorRef.current),
        afterReactionId: String(reactionCursorRef.current),
        afterSignalId: String(signalCursorRef.current),
      });
      const res = await fetch(resolveApiUrl(`/api/live/${encodeURIComponent(sid)}/sync?${qs.toString()}`), {
        headers: authHeaders(false),
      });
      if (!res.ok) return;
      const data: any = await res.json().catch(() => null);
      if (!data?.ok || !mountedRef.current) return;

      if (typeof data.viewer_count === "number") setViewerCount(data.viewer_count);
      if (typeof data.peak_viewers === "number") setPeakViewers(data.peak_viewers);
      if (typeof data.likes_count === "number") setLikesCount((prev) => Math.max(prev, data.likes_count));
      if (typeof data.is_moderator === "boolean") setIsModerator(data.is_moderator || isHostMode);

      if (data.kicked && !isHostMode) {
        cleanupAllPeersAndMedia(false);
        setPhase("kicked");
        return;
      }

      if (data.status === "ended") {
        if (!isHostMode) {
          cleanupAllPeersAndMedia(false);
          setPhase("ended");
          onStreamEnded?.();
        }
        return;
      }

      const deletedSet = new Set<number>(Array.isArray(data.deleted_comment_ids) ? data.deleted_comment_ids : []);
      if (Array.isArray(data.comments) && data.comments.length > 0) {
        const now = Date.now();
        const incoming: LiveComment[] = data.comments.map((c: any) => ({
          ...c,
          localTs: commentCursorRef.current === 0 ? safeTimestampMs(c.created_at) : now,
        }));
        setComments((prev) => {
          const map = new Map<number, LiveComment>();
          for (const item of prev) {
            if (!deletedSet.has(item.id)) map.set(item.id, item);
          }
          for (const item of incoming) {
            if (!deletedSet.has(item.id)) map.set(item.id, item);
          }
          const merged = Array.from(map.values()).sort((a, b) => a.id - b.id);
          return merged.length > MAX_CHAT_HISTORY ? merged.slice(merged.length - MAX_CHAT_HISTORY) : merged;
        });
      } else if (deletedSet.size > 0) {
        setComments((prev) => prev.filter((c) => !deletedSet.has(c.id)));
      }
      if (typeof data.comment_cursor === "number") {
        commentCursorRef.current = Math.max(commentCursorRef.current, data.comment_cursor);
      }

      const hadInitialReactionCursor = reactionCursorRef.current > 0;
      if (typeof data.reaction_cursor === "number") {
        reactionCursorRef.current = Math.max(reactionCursorRef.current, data.reaction_cursor);
      }
      if (hadInitialReactionCursor && Array.isArray(data.reactions)) {
        for (const r of data.reactions) {
          if (Number(r.user_id) === meId) continue;
          const emoji = (LIVE_REACTIONS.some((x) => x.emoji === r.emoji) ? r.emoji : "❤️") as LiveReactionEmoji;
          spawnHearts(emoji, Math.min(4, Number(r.count) || 1));
        }
      }

      if (typeof data.signal_cursor === "number") {
        signalCursorRef.current = Math.max(signalCursorRef.current, data.signal_cursor);
      }
      if (Array.isArray(data.signals) && data.signals.length > 0) {
        await handleSignals(data.signals);
      }

      if (Array.isArray(data.active_viewers)) {
        setActiveViewers(data.active_viewers);
      }
    } catch {
      // Transient weak-network failure; next poll recovers cleanly
    } finally {
      syncInFlightRef.current = false;
    }
  }, [authHeaders, cleanupAllPeersAndMedia, handleSignals, isHostMode, meId, onStreamEnded, spawnHearts]);

  // Attach local camera stream whenever available
  const attachLocalStream = useCallback((ms: MediaStream | null) => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = ms;
      if (ms) {
        localVideoRef.current.muted = true;
        localVideoRef.current.play().catch(() => {});
      }
    }
    if (ambientVideoRef.current) {
      ambientVideoRef.current.srcObject = ms;
      if (ms) {
        ambientVideoRef.current.muted = true;
        ambientVideoRef.current.play().catch(() => {});
      }
    }
  }, []);

  // Initialize broadcaster camera preview on mount (setup phase)
  useEffect(() => {
    if (!open || !isHostMode) return;
    mountedRef.current = true;
    let cancelled = false;

    const initCamera = async () => {
      try {
        const res = await getCallMediaStream("video", facingMode, "balanced");
        if (cancelled || !mountedRef.current) {
          res.stream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = res.stream;
        setCamOff(!res.videoEnabled);
        setVideoReady(res.videoEnabled);
        attachLocalStream(res.stream);
      } catch (err: any) {
        if (!cancelled) {
          setErrorText(err?.message || "Camera and microphone access is required to go live.");
          setPhase("error");
        }
      }
    };

    initCamera();

    return () => {
      cancelled = true;
    };
  }, [open, isHostMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Initialize viewer mode: load real stream metadata & request WebRTC offer from host
  useEffect(() => {
    if (!open || isHostMode) return;
    mountedRef.current = true;
    const targetId = propStreamId || initialStream?.id;
    if (!targetId) {
      setErrorText("Live stream not found.");
      setPhase("error");
      return;
    }

    let cancelled = false;
    setStreamId(targetId);
    streamIdRef.current = targetId;

    const bootstrapViewer = async () => {
      try {
        const res = await fetch(resolveApiUrl(`/api/live/${encodeURIComponent(targetId)}`), {
          headers: authHeaders(false),
        });
        const data: any = await res.json().catch(() => null);
        if (cancelled || !mountedRef.current) return;
        if (!res.ok || !data?.ok || !data?.stream) {
          setErrorText(data?.error || "This live stream is no longer available.");
          setPhase("error");
          return;
        }
        const s = data.stream as LiveStreamSummary;
        setStream(s);
        hostIdRef.current = Number(s.host_id) || 0;
        setViewerCount(s.viewer_count || 0);
        setPeakViewers(s.peak_viewers || 0);
        setLikesCount(s.likes_count || 0);
        setIsFollowing(Boolean(s.is_following));
        setIsModerator(Boolean(s.is_moderator));
        startedAtMsRef.current = safeTimestampMs(s.started_at);

        if (s.is_kicked) {
          setPhase("kicked");
          return;
        }
        if (s.status !== "live") {
          setPhase("ended");
          return;
        }

        setPhase("live");
        await runSync();

        if (meId > 0 && !joinSentRef.current && hostIdRef.current > 0 && hostIdRef.current !== meId) {
          joinSentRef.current = true;
          await postSignal(hostIdRef.current, "join_request", { reason: "initial" });
        }
      } catch {
        if (!cancelled) {
          setErrorText("Could not connect to this live stream. Check your internet and try again.");
          setPhase("error");
        }
      }
    };

    bootstrapViewer();

    return () => {
      cancelled = true;
    };
  }, [open, isHostMode, propStreamId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Active polling loop (pauses when tab is backgrounded)
  useEffect(() => {
    if (!open || phase !== "live" || !streamId) return;
    runSync();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        runSync();
      }
    }, 1800);

    const onVis = () => {
      if (document.visibilityState === "visible") runSync();
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [open, phase, streamId, runSync]);

  // Live duration timer + floating comment expiry ticker
  useEffect(() => {
    if (!open || phase !== "live") return;
    const t = window.setInterval(() => {
      setOverlayTick(Date.now());
      if (startedAtMsRef.current > 0) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAtMsRef.current) / 1000)));
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [open, phase]);

  // Mobile keyboard-safe toolbar lift using visualViewport
  useEffect(() => {
    if (!open) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const diff = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKeyboardOffset(diff > 60 ? diff : 0);
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [open]);

  // Lock body scroll & guarantee cleanup on unmount / pagehide
  useEffect(() => {
    if (!open) return;
    mountedRef.current = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handlePageHide = () => {
      if (!isHostMode && streamIdRef.current && hostIdRef.current > 0) {
        postSignal(hostIdRef.current, "leave", null);
      }
      cleanupAllPeersAndMedia(false);
    };
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      mountedRef.current = false;
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("pagehide", handlePageHide);
      if (reactionFlushTimerRef.current) window.clearTimeout(reactionFlushTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      try {
        if (recorderRef.current && recorderRef.current.state !== "inactive") {
          recorderRef.current.stop();
        }
      } catch {}
      if (!isHostMode && streamIdRef.current && hostIdRef.current > 0) {
        postSignal(hostIdRef.current, "leave", null);
      }
      cleanupAllPeersAndMedia(false);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Broadcaster: Go Live (creates real D1 stream + starts MediaRecorder)
  const handleGoLive = useCallback(async () => {
    if (!meId || phase === "starting") return;
    setPhase("starting");
    setErrorText(null);

    try {
      const res = await fetch(resolveApiUrl("/api/live/streams"), {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ title: titleInput.trim().slice(0, 120) }),
      });
      const data: any = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data?.stream?.id) {
        throw new Error(data?.error || "Could not start live stream.");
      }

      const created = data.stream as LiveStreamSummary;
      setStreamId(created.id);
      streamIdRef.current = created.id;
      hostIdRef.current = Number(created.host_id) || meId;
      setStream(created);
      startedAtMsRef.current = safeTimestampMs(created.started_at);
      setElapsedSec(0);
      commentCursorRef.current = 0;
      reactionCursorRef.current = 0;
      signalCursorRef.current = 0;

      // Start local recording for replay upload to R2
      recordedChunksRef.current = [];
      if (localStreamRef.current && typeof MediaRecorder !== "undefined") {
        try {
          const mimeType = pickRecorderMimeType();
          const recorder = mimeType
            ? new MediaRecorder(localStreamRef.current, { mimeType, videoBitsPerSecond: 900_000 })
            : new MediaRecorder(localStreamRef.current);
          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
          };
          recorder.start(1000);
          recorderRef.current = recorder;
        } catch {
          recorderRef.current = null;
        }
      }

      setPhase("live");
      try {
        window.dispatchEvent(
          new CustomEvent("live-stream-updated", {
            detail: {
              live_stream_id: created.id,
              post_id: created.post_id ?? null,
              live_status: "live",
              viewer_count: 0,
              thumbnail_url: created.thumbnail_url ?? null,
            },
          })
        );
      } catch {}
      showToast("You're live!");
    } catch (err: any) {
      setErrorText(err?.message || "Failed to go live. Please try again.");
      setPhase("setup");
    }
  }, [authHeaders, meId, phase, showToast, titleInput]);

  // Upload recorded live replay Blob to Cloudflare R2 via existing /api/upload
  const uploadRecordingToR2 = useCallback(
    async (sid: string, blob: Blob) => {
      if (!blob || blob.size < 1024) {
        setUploadState("idle");
        return;
      }
      setUploadState("uploading");
      setUploadError(null);
      try {
        const ext = blob.type.includes("mp4") ? "mp4" : "webm";
        const file = new File([blob], `live-${sid}.${ext}`, { type: blob.type || "video/webm" });
        const fd = new FormData();
        fd.append("file", file);
        fd.append("folder", "posts/videos");

        const res = await fetch(resolveApiUrl("/api/upload"), {
          method: "POST",
          headers: meId > 0 ? { "x-user-id": String(meId) } : undefined,
          body: fd,
        });
        const data: any = await res.json().catch(() => null);
        const url = String(data?.video_url || data?.url || "").trim();
        if (!res.ok || !url) {
          throw new Error(data?.error || "Upload failed");
        }

        const saveRes = await fetch(resolveApiUrl(`/api/live/${encodeURIComponent(sid)}`), {
          method: "POST",
          headers: authHeaders(true),
          body: JSON.stringify({ action: "save_recording", recording_url: url }),
        }).catch(() => null);
        const saveData: any = saveRes ? await saveRes.json().catch(() => null) : null;

        try {
          window.dispatchEvent(
            new CustomEvent("live-stream-updated", {
              detail: {
                live_stream_id: sid,
                post_id: saveData?.post_id ?? stream?.post_id ?? null,
                live_status: "ended",
                recording_url: url,
                viewer_count: 0,
              },
            })
          );
        } catch {}

        if (mountedRef.current) {
          setRecordingUrl(url);
          setUploadState("saved");
        }
      } catch (err: any) {
        if (mountedRef.current) {
          setUploadState("error");
          setUploadError(err?.message || "Could not upload recording.");
        }
      }
    },
    [authHeaders, meId]
  );

  // Broadcaster: End live stream, stop media, persist summary & upload recording
  const handleEndBroadcast = useCallback(async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    const sid = streamIdRef.current;

    let recordedBlob: Blob | null = null;
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recordedBlob = await new Promise<Blob | null>((resolve) => {
        const rec = recorderRef.current!;
        const timer = window.setTimeout(() => resolve(null), 2000);
        rec.onstop = () => {
          window.clearTimeout(timer);
          const type = rec.mimeType || "video/webm";
          resolve(recordedChunksRef.current.length ? new Blob(recordedChunksRef.current, { type }) : null);
        };
        try {
          rec.stop();
        } catch {
          window.clearTimeout(timer);
          resolve(null);
        }
      });
    }
    recorderRef.current = null;

    await flushReactions();
    cleanupAllPeersAndMedia(false);

    const finalDuration = startedAtMsRef.current > 0
      ? Math.max(0, Math.floor((Date.now() - startedAtMsRef.current) / 1000))
      : elapsedSec;

    let finalSummary = {
      title: stream?.title || titleInput.trim(),
      durationSec: finalDuration,
      peakViewers: Math.max(peakViewers, viewerCount),
      likesCount,
      commentsCount: comments.filter((c) => c.kind === "comment").length,
    };

    if (sid) {
      try {
        const res = await fetch(resolveApiUrl(`/api/live/${encodeURIComponent(sid)}`), {
          method: "POST",
          headers: authHeaders(true),
          body: JSON.stringify({ action: "end" }),
        });
        const data: any = await res.json().catch(() => null);
        if (data?.ok && data?.stream) {
          finalSummary = {
            title: data.stream.title || finalSummary.title,
            durationSec: finalDuration,
            peakViewers: Math.max(finalSummary.peakViewers, Number(data.stream.peak_viewers) || 0),
            likesCount: Math.max(finalSummary.likesCount, Number(data.stream.likes_count) || 0),
            commentsCount: Math.max(finalSummary.commentsCount, Number(data.stream.comments_count) || 0),
          };
        }
      } catch {}
    }

    setEndedSummary(finalSummary);
    setPhase("ended");
    if (sid) {
      try {
        window.dispatchEvent(
          new CustomEvent("live-stream-updated", {
            detail: {
              live_stream_id: sid,
              post_id: stream?.post_id ?? null,
              live_status: "ended",
              viewer_count: 0,
            },
          })
        );
      } catch {}
    }
    onStreamEnded?.();

    if (sid && recordedBlob && recordedBlob.size > 1024) {
      uploadRecordingToR2(sid, recordedBlob);
    }
  }, [
    authHeaders,
    cleanupAllPeersAndMedia,
    comments,
    elapsedSec,
    flushReactions,
    likesCount,
    onStreamEnded,
    peakViewers,
    stream?.title,
    titleInput,
    uploadRecordingToR2,
    viewerCount,
  ]);

  // Media toggles (broadcaster)
  const toggleMic = () => {
    const ms = localStreamRef.current;
    if (!ms) return;
    const nextMuted = !micMuted;
    ms.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setMicMuted(nextMuted);
  };

  const toggleCam = () => {
    const ms = localStreamRef.current;
    if (!ms) return;
    const nextOff = !camOff;
    ms.getVideoTracks().forEach((t) => {
      t.enabled = !nextOff;
    });
    setCamOff(nextOff);
  };

  const flipCamera = async () => {
    const nextFacing = facingMode === "user" ? "environment" : "user";
    setFacingMode(nextFacing);
    try {
      const res = await getCallMediaStream("video", nextFacing, "balanced");
      const newVideoTrack = res.stream.getVideoTracks()[0];
      // Stop unused audio track from the second capture
      res.stream.getAudioTracks().forEach((t) => t.stop());
      if (!newVideoTrack) return;
      newVideoTrack.enabled = !camOff;

      const oldStream = localStreamRef.current;
      if (oldStream) {
        const oldVideoTracks = oldStream.getVideoTracks();
        oldStream.addTrack(newVideoTrack);
        oldVideoTracks.forEach((t) => {
          oldStream.removeTrack(t);
          t.stop();
        });
        attachLocalStream(oldStream);
      } else {
        localStreamRef.current = new MediaStream([newVideoTrack]);
        attachLocalStream(localStreamRef.current);
      }

      // Replace outgoing track on every active viewer peer connection smoothly
      hostPeersRef.current.forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (sender) sender.replaceTrack(newVideoTrack).catch(() => {});
      });
    } catch {
      showToast("Could not switch camera");
    }
  };

  // Viewer: follow/unfollow host via existing /api/user-follows
  const handleFollowToggle = async () => {
    const hostId = hostIdRef.current;
    if (!meId || !hostId || hostId === meId || followBusy) return;
    setFollowBusy(true);
    const next = !isFollowing;
    setIsFollowing(next);
    try {
      const url = next
        ? resolveApiUrl("/api/user-follows")
        : resolveApiUrl(`/api/user-follows?follower_id=${meId}&following_id=${hostId}`);
      const res = await fetch(url, {
        method: next ? "POST" : "DELETE",
        headers: authHeaders(next),
        ...(next ? { body: JSON.stringify({ follower_id: meId, following_id: hostId }) } : {}),
      });
      if (!res.ok) throw new Error("Follow failed");
      onFollowChange?.(hostId, next);
      if (next && streamIdRef.current) {
        fetch(resolveApiUrl(`/api/live/${encodeURIComponent(streamIdRef.current)}/comment`), {
          method: "POST",
          headers: authHeaders(true),
          body: JSON.stringify({ kind: "follow" }),
        }).catch(() => {});
      }
    } catch {
      setIsFollowing(!next);
      showToast("Could not update follow");
    } finally {
      setFollowBusy(false);
    }
  };

  // Send live comment
  const handleSendComment = async () => {
    const sid = streamIdRef.current;
    const text = draft.trim();
    if (!sid || !text || sendingComment || !meId) return;
    setSendingComment(true);
    try {
      const res = await fetch(resolveApiUrl(`/api/live/${encodeURIComponent(sid)}/comment`), {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ text }),
      });
      const data: any = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data?.comment) {
        showToast(data?.error || "Could not send comment");
        return;
      }
      setDraft("");
      const created: LiveComment = { ...data.comment, localTs: Date.now() };
      setComments((prev) => {
        if (prev.some((c) => c.id === created.id)) return prev;
        const next = [...prev, created];
        return next.length > MAX_CHAT_HISTORY ? next.slice(next.length - MAX_CHAT_HISTORY) : next;
      });
      commentCursorRef.current = Math.max(commentCursorRef.current, created.id);
    } catch {
      showToast("Network issue sending comment");
    } finally {
      setSendingComment(false);
    }
  };

  // Delete comment (host, mod, or author)
  const handleDeleteComment = async (commentId: number) => {
    const sid = streamIdRef.current;
    if (!sid || !commentId) return;
    setComments((prev) => prev.filter((c) => c.id !== commentId));
    try {
      await fetch(
        resolveApiUrl(`/api/live/${encodeURIComponent(sid)}/comment?comment_id=${commentId}`),
        { method: "DELETE", headers: authHeaders(false) }
      );
    } catch {}
  };

  // Moderate viewer (kick / block / promote_mod / demote_mod)
  const handleModerateUser = async (
    targetUserId: number,
    action: "kick" | "block" | "promote_mod" | "demote_mod"
  ) => {
    const sid = streamIdRef.current;
    if (!sid || !targetUserId) return;
    try {
      const res = await fetch(resolveApiUrl(`/api/live/${encodeURIComponent(sid)}/moderate`), {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ target_user_id: targetUserId, action }),
      });
      const data: any = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || "Action failed");
        return;
      }
      if (action === "kick" || action === "block") {
        setActiveViewers((prev) => prev.filter((v) => v.user_id !== targetUserId));
        setComments((prev) => prev.filter((c) => c.user_id !== targetUserId));
        const pc = hostPeersRef.current.get(targetUserId);
        if (pc) {
          try {
            pc.close();
          } catch {}
          hostPeersRef.current.delete(targetUserId);
        }
        showToast(action === "block" ? "User blocked" : "Viewer removed");
      } else {
        const promoted = action === "promote_mod";
        setActiveViewers((prev) =>
          prev.map((v) => (v.user_id === targetUserId ? { ...v, is_moderator: promoted } : v))
        );
        setComments((prev) =>
          prev.map((c) => (c.user_id === targetUserId ? { ...c, is_moderator: promoted } : c))
        );
        showToast(promoted ? "Moderator added" : "Moderator removed");
      }
    } catch {
      showToast("Could not update viewer");
    }
  };

  // Share live stream link
  const handleShare = async () => {
    const sid = streamIdRef.current;
    if (!sid) return;
    const shareUrl = `${window.location.origin}/?live=${encodeURIComponent(sid)}`;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({
          title: stream?.title || `${hostName} is live`,
          text: stream?.title || `Watch ${hostName} live now`,
          url: shareUrl,
        });
        return;
      }
    } catch {
      // User dismissed share sheet; fall through only if clipboard available
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast("Live link copied");
    } catch {
      showToast("Could not copy link");
    }
  };

  const handleCloseButton = () => {
    if (isHostMode && phase === "live") {
      handleEndBroadcast();
      return;
    }
    onClose();
  };

  const handleStageTap = () => {
    setShowEmojiPicker(false);
    if (phase !== "live") return;
    const now = Date.now();
    if (now - lastTapRef.current < 300) {
      sendReaction("❤️");
    }
    lastTapRef.current = now;
  };

  const handleShareReplay = async (url: string, recTitle: string) => {
    if (!onShareReplayToFeed || sharedToFeed) return;
    try {
      await onShareReplayToFeed(url, recTitle);
      setSharedToFeed(true);
      showToast("Replay shared to feed");
    } catch {
      showToast("Could not share replay");
    }
  };

  // Filtered floating overlay comments (newest 6 within the last ~16 seconds)
  const overlayComments = useMemo(() => {
    if (!comments.length) return [];
    const cutoff = overlayTick - OVERLAY_WINDOW_MS;
    const recent = comments.filter((c) => (c.localTs ?? overlayTick) >= cutoff);
    return recent.slice(Math.max(0, recent.length - OVERLAY_MAX));
  }, [comments, overlayTick]);

  if (!open) return null;

  const hostName = isHostMode
    ? currentUser?.name || (currentUser as any)?.username || "You"
    : stream?.host_name || "Creator";
  const hostAvatar = isHostMode ? getSafeUserAvatar(currentUser) : stream?.host_avatar || null;
  const hostVerified = isHostMode ? Boolean((currentUser as any)?.is_verified) : Boolean(stream?.host_verified);
  const displayTitle = isHostMode ? stream?.title || titleInput.trim() : stream?.title || "";

  return (
    <div
      className="fixed inset-0 z-[9990] bg-[#05060A] flex items-center justify-center overflow-hidden select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Live stream"
    >
      <style>{LIVE_STYLES}</style>

      {/* Subtle ambient blurred video backdrop on wider desktop viewports */}
      <div className="hidden md:block absolute inset-0 overflow-hidden pointer-events-none">
        <video
          ref={ambientVideoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-cover scale-110 blur-3xl opacity-30 ${
            isHostMode && facingMode === "user" ? "-scale-x-100" : ""
          }`}
        />
        <div className="absolute inset-0 bg-black/55" />
      </div>

      {/* Main 9:16 portrait stage (full edge-to-edge on mobile) */}
      <div className="relative w-full h-[100dvh] md:h-[min(100dvh,920px)] md:aspect-[9/16] md:max-w-[520px] md:rounded-2xl overflow-hidden bg-[#0B0C10] md:shadow-2xl md:border md:border-white/10">
        {/* Live video surface */}
        <div className="absolute inset-0" onClick={handleStageTap}>
          {isHostMode ? (
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${facingMode === "user" ? "-scale-x-100" : ""} ${
                camOff ? "opacity-0" : "opacity-100"
              } transition-opacity duration-200`}
            />
          ) : (
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              muted={!remoteUnmuted}
              className={`w-full h-full object-cover ${hasRemoteStream ? "opacity-100" : "opacity-0"} transition-opacity duration-300`}
            />
          )}

          {/* Subtle fallback when camera is off or waiting for video frames */}
          {((isHostMode && camOff) || (!isHostMode && !hasRemoteStream && phase === "live")) && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B0C10] px-6 text-center">
              {hostAvatar ? (
                <img
                  src={hostAvatar}
                  alt={hostName}
                  referrerPolicy="no-referrer"
                  className="w-24 h-24 rounded-full object-cover border-2 border-white/20 mb-4"
                />
              ) : (
                <div className="w-24 h-24 rounded-full bg-white/12 text-white text-[28px] font-bold flex items-center justify-center mb-4">
                  {getInitials(hostName)}
                </div>
              )}
              <p className="text-[15px] font-semibold text-white">
                {isHostMode ? "Camera is paused" : `Connecting to ${hostName}…`}
              </p>
              {!isHostMode && connStatus === "reconnecting" && (
                <p className="text-[12px] text-white/60 mt-1">Reconnecting on your current network…</p>
              )}
            </div>
          )}

          {/* Top & bottom transparent scrims for crisp readability */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/70 via-black/30 to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-64 bg-gradient-to-t from-black/82 via-black/38 to-transparent" />
        </div>

        {/* Floating toast feedback */}
        {toast && (
          <div className="pointer-events-none absolute top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-black/75 backdrop-blur-md text-white text-[13px] font-medium whitespace-nowrap shadow-lg">
            {toast}
          </div>
        )}

        {/* Tap-to-unmute unlock pill when autoplay mutes remote viewer audio */}
        {!isHostMode && needsPlayTap && phase === "live" && (
          <button
            type="button"
            onClick={() => {
              if (remoteVideoRef.current) {
                remoteVideoRef.current.muted = false;
                remoteVideoRef.current.play().catch(() => {});
              }
              setRemoteUnmuted(true);
              setNeedsPlayTap(false);
            }}
            className="absolute top-24 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-4 py-2 rounded-full bg-black/65 backdrop-blur-md text-white text-[13px] font-semibold border border-white/15 active:scale-95 transition-transform"
          >
            <i className="fas fa-volume-mute text-amber-300" />
            <span>Tap to unmute</span>
          </button>
        )}

        {/* ============================================================
            PRE-LIVE SETUP VIEW (Broadcaster)
            ============================================================ */}
        {isHostMode && (phase === "setup" || phase === "starting") && (
          <>
            <div className="live-safe-top absolute inset-x-0 top-0 z-20 px-3 flex items-center justify-between">
              <button
                type="button"
                onClick={onClose}
                className="min-w-[44px] min-h-[44px] rounded-full bg-black/40 backdrop-blur-md text-white flex items-center justify-center hover:bg-black/60 active:scale-95 transition-all"
                aria-label="Close live setup"
              >
                <i className="fas fa-times text-[18px]" />
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={flipCamera}
                  className="min-w-[44px] min-h-[44px] rounded-full bg-black/40 backdrop-blur-md text-white flex items-center justify-center hover:bg-black/60 active:scale-95 transition-all"
                  aria-label="Flip camera"
                >
                  <i className="fas fa-sync-alt text-[15px]" />
                </button>
                <button
                  type="button"
                  onClick={toggleMic}
                  className={`min-w-[44px] min-h-[44px] rounded-full backdrop-blur-md flex items-center justify-center active:scale-95 transition-all ${
                    micMuted ? "bg-rose-500/80 text-white" : "bg-black/40 text-white hover:bg-black/60"
                  }`}
                  aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
                >
                  <i className={`fas ${micMuted ? "fa-microphone-slash" : "fa-microphone"} text-[15px]`} />
                </button>
                <button
                  type="button"
                  onClick={toggleCam}
                  className={`min-w-[44px] min-h-[44px] rounded-full backdrop-blur-md flex items-center justify-center active:scale-95 transition-all ${
                    camOff ? "bg-rose-500/80 text-white" : "bg-black/40 text-white hover:bg-black/60"
                  }`}
                  aria-label={camOff ? "Turn camera on" : "Turn camera off"}
                >
                  <i className={`fas ${camOff ? "fa-video-slash" : "fa-video"} text-[15px]`} />
                </button>
              </div>
            </div>

            <div
              className="live-safe-bottom absolute inset-x-0 bottom-0 z-20 px-4 flex flex-col gap-3"
              style={{ marginBottom: keyboardOffset }}
            >
              <div className="flex items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-black/45 backdrop-blur-md">
                {hostAvatar ? (
                  <img
                    src={hostAvatar}
                    alt={hostName}
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded-full object-cover border border-white/25 shrink-0"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-white/20 text-white text-[13px] font-bold flex items-center justify-center shrink-0">
                    {getInitials(hostName)}
                  </div>
                )}
                <input
                  type="text"
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  maxLength={120}
                  placeholder="Add a live title…"
                  className="flex-1 min-w-0 bg-transparent text-white placeholder:text-white/60 text-[15px] font-medium focus:outline-none"
                />
              </div>

              {errorText && (
                <p className="text-[13px] text-amber-300 text-center">{errorText}</p>
              )}

              <button
                type="button"
                onClick={handleGoLive}
                disabled={phase === "starting" || !videoReady && !localStreamRef.current}
                className="w-full h-13 min-h-[52px] rounded-full bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-50 text-white text-[16px] font-bold tracking-wide shadow-lg shadow-red-600/30 active:scale-[0.98] transition-all flex items-center justify-center gap-2"
              >
                {phase === "starting" ? (
                  <>
                    <i className="fas fa-circle-notch fa-spin text-[15px]" />
                    <span>Starting live…</span>
                  </>
                ) : (
                  <>
                    <span className="w-2.5 h-2.5 rounded-full bg-white" />
                    <span>Go Live</span>
                  </>
                )}
              </button>
            </div>
          </>
        )}

        {/* ============================================================
            ACTIVE LIVE OVERLAY (Viewer & Broadcaster)
            ============================================================ */}
        {phase === "live" && (
          <>
            {/* Top info bar */}
            <div className="live-safe-top absolute inset-x-0 top-0 z-20 px-3 flex flex-col gap-1.5 pointer-events-none">
              <div className="flex items-center justify-between gap-2">
                {/* Broadcaster compact capsule */}
                <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-black/38 backdrop-blur-md pl-1 pr-2 py-1 min-w-0 max-w-[66%]">
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = hostIdRef.current;
                      if (targetId && onProfileClick) {
                        onClose();
                        onProfileClick(targetId);
                      }
                    }}
                    className="flex items-center gap-2 min-w-0 text-left"
                  >
                    {hostAvatar ? (
                      <img
                        src={hostAvatar}
                        alt={hostName}
                        referrerPolicy="no-referrer"
                        className="w-9 h-9 rounded-full object-cover border border-white/25 shrink-0"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-white/20 text-white text-[12px] font-bold flex items-center justify-center shrink-0">
                        {getInitials(hostName)}
                      </div>
                    )}
                    <div className="min-w-0 leading-tight pr-0.5">
                      <div className="flex items-center gap-1">
                        <span className="text-[13px] font-bold text-white truncate">{hostName}</span>
                        {hostVerified && <VerifiedBadge size={12} />}
                      </div>
                      <div className="text-[11px] text-white/75 tabular-nums truncate">
                        {isHostMode ? formatDuration(elapsedSec) : `${formatCompactCount(likesCount)} likes`}
                      </div>
                    </div>
                  </button>

                  {!isHostMode && hostIdRef.current !== meId && meId > 0 && (
                    <button
                      type="button"
                      disabled={followBusy}
                      onClick={handleFollowToggle}
                      className={`min-h-[30px] px-3 rounded-full text-[12px] font-bold transition-all active:scale-95 whitespace-nowrap shrink-0 ${
                        isFollowing
                          ? "bg-white/15 text-white"
                          : "bg-[#EF4444] hover:bg-[#DC2626] text-white"
                      }`}
                    >
                      {isFollowing ? "Following" : "Follow"}
                    </button>
                  )}
                </div>

                {/* Right indicators: LIVE + Viewer count + Close */}
                <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
                  <div className="flex items-center gap-1.5 rounded-full bg-black/38 backdrop-blur-md px-2.5 h-8">
                    <span className="inline-flex items-center gap-1 text-[11px] font-extrabold tracking-wide text-white bg-[#EF4444] px-1.5 py-0.5 rounded">
                      <span className="w-1.5 h-1.5 rounded-full bg-white" />
                      LIVE
                    </span>
                    <button
                      type="button"
                      onClick={() => (isModerator ? setShowViewersSheet(true) : undefined)}
                      className={`inline-flex items-center gap-1 text-[12px] font-semibold text-white tabular-nums ${
                        isModerator ? "cursor-pointer" : "cursor-default"
                      }`}
                      aria-label={`${viewerCount} viewers`}
                    >
                      <i className="fas fa-eye text-[10px] text-white/80" />
                      {formatCompactCount(viewerCount)}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleCloseButton}
                    className="min-w-[38px] min-h-[38px] rounded-full bg-black/38 backdrop-blur-md text-white flex items-center justify-center hover:bg-black/60 active:scale-95 transition-all"
                    aria-label={isHostMode ? "End live broadcast" : "Close live stream"}
                  >
                    <i className={`fas ${isHostMode ? "fa-power-off text-rose-400" : "fa-times"} text-[15px]`} />
                  </button>
                </div>
              </div>

              {displayTitle && (
                <p className="text-[13px] font-medium text-white/90 drop-shadow px-1 truncate">
                  {displayTitle}
                </p>
              )}
            </div>

            {/* Broadcaster floating right-side media controls */}
            {isHostMode && (
              <div className="absolute right-3 top-24 z-20 flex flex-col gap-2">
                <button
                  type="button"
                  onClick={flipCamera}
                  className="min-w-[44px] min-h-[44px] rounded-full bg-black/40 backdrop-blur-md text-white flex items-center justify-center hover:bg-black/60 active:scale-95 transition-all"
                  aria-label="Flip camera"
                >
                  <i className="fas fa-sync-alt text-[15px]" />
                </button>
                <button
                  type="button"
                  onClick={toggleMic}
                  className={`min-w-[44px] min-h-[44px] rounded-full backdrop-blur-md flex items-center justify-center active:scale-95 transition-all ${
                    micMuted ? "bg-rose-500/85 text-white" : "bg-black/40 text-white hover:bg-black/60"
                  }`}
                  aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
                >
                  <i className={`fas ${micMuted ? "fa-microphone-slash" : "fa-microphone"} text-[15px]`} />
                </button>
                <button
                  type="button"
                  onClick={toggleCam}
                  className={`min-w-[44px] min-h-[44px] rounded-full backdrop-blur-md flex items-center justify-center active:scale-95 transition-all ${
                    camOff ? "bg-rose-500/85 text-white" : "bg-black/40 text-white hover:bg-black/60"
                  }`}
                  aria-label={camOff ? "Turn camera on" : "Turn camera off"}
                >
                  <i className={`fas ${camOff ? "fa-video-slash" : "fa-video"} text-[15px]`} />
                </button>
                <button
                  type="button"
                  onClick={() => setShowViewersSheet(true)}
                  className="min-w-[44px] min-h-[44px] rounded-full bg-black/40 backdrop-blur-md text-white flex items-center justify-center hover:bg-black/60 active:scale-95 transition-all"
                  aria-label="Manage active viewers"
                >
                  <i className="fas fa-users text-[15px]" />
                </button>
              </div>
            )}

            {/* Floating animated reactions layer (memoized, compositor-only) */}
            <LiveFloatingHearts hearts={hearts} />

            {/* Bottom floating comments + translucent action bar */}
            <div
              className="live-safe-bottom absolute inset-x-0 bottom-0 z-20 px-3 flex flex-col gap-2.5 transition-[margin] duration-150"
              style={{ marginBottom: keyboardOffset }}
            >
              {/* Floating comments near bottom-left */}
              <div className="pr-16">
                <LiveCommentsOverlay
                  comments={overlayComments}
                  onOpenChat={() => setShowChatSheet(true)}
                />
              </div>

              {/* Quick reaction popover */}
              {showEmojiPicker && (
                <div className="flex items-center justify-center gap-1.5 self-end rounded-full bg-black/75 backdrop-blur-xl px-2.5 py-1.5 border border-white/15 shadow-xl">
                  {LIVE_REACTIONS.map((r) => (
                    <button
                      key={r.emoji}
                      type="button"
                      onClick={() => {
                        sendReaction(r.emoji);
                        setShowEmojiPicker(false);
                      }}
                      className="min-w-[40px] min-h-[40px] rounded-full hover:bg-white/15 text-[22px] flex items-center justify-center active:scale-90 transition-transform"
                      aria-label={r.label}
                    >
                      {r.emoji}
                    </button>
                  ))}
                </div>
              )}

              {/* Bottom toolbar */}
              <div className="flex items-center gap-1.5">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSendComment();
                  }}
                  className="flex-1 min-w-0 flex items-center h-11 rounded-full bg-black/45 backdrop-blur-md border border-white/15 pl-3.5 pr-1"
                >
                  <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={meId ? "Add comment…" : "Sign in to comment"}
                    disabled={!meId}
                    maxLength={280}
                    className="flex-1 min-w-0 bg-transparent text-white placeholder:text-white/60 text-[14px] focus:outline-none disabled:opacity-60"
                  />
                  {draft.trim() ? (
                    <button
                      type="submit"
                      disabled={sendingComment}
                      className="min-w-[36px] min-h-[36px] rounded-full bg-[#1877F2] text-white flex items-center justify-center active:scale-90 transition-transform shrink-0"
                      aria-label="Send comment"
                    >
                      <i className="fas fa-paper-plane text-[12px]" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowChatSheet(true)}
                      className="min-w-[36px] min-h-[36px] rounded-full text-white/70 hover:text-white flex items-center justify-center shrink-0"
                      aria-label="Open full live chat"
                    >
                      <i className="far fa-comment-dots text-[16px]" />
                    </button>
                  )}
                </form>

                {/* Gift preview button (cleanly disabled inside sheet) */}
                {!isHostMode && (
                  <button
                    type="button"
                    onClick={() => setShowGiftSheet(true)}
                    className="min-w-[44px] min-h-[44px] rounded-full bg-black/45 backdrop-blur-md border border-white/10 text-amber-300 flex items-center justify-center active:scale-90 transition-transform shrink-0"
                    aria-label="Gifts"
                  >
                    <i className="fas fa-gift text-[17px]" />
                  </button>
                )}

                {/* Share button */}
                <button
                  type="button"
                  onClick={handleShare}
                  className="min-w-[44px] min-h-[44px] rounded-full bg-black/45 backdrop-blur-md border border-white/10 text-white flex items-center justify-center active:scale-90 transition-transform shrink-0"
                  aria-label="Share live stream"
                >
                  <i className="fas fa-share text-[15px]" />
                </button>

                {/* Reaction burst + picker */}
                <div className="relative flex items-center shrink-0">
                  <button
                    type="button"
                    onClick={() => sendReaction("❤️")}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setShowEmojiPicker((v) => !v);
                    }}
                    className="min-w-[44px] min-h-[44px] rounded-full bg-gradient-to-br from-rose-500 to-pink-600 text-white flex items-center justify-center shadow-lg shadow-rose-500/30 active:scale-90 transition-transform"
                    aria-label="Send heart reaction"
                  >
                    <i className="fas fa-heart text-[18px]" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowEmojiPicker((v) => !v)}
                    className="absolute -top-2 -right-1 w-5 h-5 rounded-full bg-black/75 border border-white/25 text-white text-[9px] flex items-center justify-center"
                    aria-label="More reactions"
                  >
                    <i className="fas fa-chevron-up" />
                  </button>
                </div>

                {/* Broadcaster End button */}
                {isHostMode && (
                  <button
                    type="button"
                    onClick={handleEndBroadcast}
                    className="min-h-[44px] px-3.5 rounded-full bg-[#EF4444] hover:bg-[#DC2626] text-white text-[13px] font-bold active:scale-95 transition-all shrink-0 whitespace-nowrap"
                  >
                    End
                  </button>
                )}
              </div>
            </div>

            {/* Bottom Sheets */}
            <LiveChatSheet
              open={showChatSheet}
              onClose={() => setShowChatSheet(false)}
              comments={comments}
              draft={draft}
              onDraftChange={setDraft}
              onSend={handleSendComment}
              sending={sendingComment}
              canModerate={isModerator}
              currentUserId={meId}
              hostId={hostIdRef.current}
              isHost={isHostMode}
              onDeleteComment={handleDeleteComment}
              onModerateUser={handleModerateUser}
            />
            <LiveGiftSheet
              open={showGiftSheet}
              onClose={() => setShowGiftSheet(false)}
            />
            <LiveViewersSheet
              open={showViewersSheet}
              onClose={() => setShowViewersSheet(false)}
              viewerCount={viewerCount}
              viewers={activeViewers}
              isHost={isHostMode}
              onModerate={handleModerateUser}
            />
          </>
        )}

        {/* ============================================================
            CONNECTING / KICKED / ERROR / ENDED STATES
            ============================================================ */}
        {phase === "connecting" && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#0B0C10] text-white px-6 text-center">
            <i className="fas fa-circle-notch fa-spin text-[28px] text-[#EF4444] mb-3" />
            <p className="text-[15px] font-semibold">Joining live stream…</p>
          </div>
        )}

        {phase === "kicked" && (
          <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#0B0C10]/96 px-6 text-center">
            <div className="w-14 h-14 rounded-full bg-amber-500/20 text-amber-300 flex items-center justify-center mb-4">
              <i className="fas fa-user-slash text-[22px]" />
            </div>
            <h2 className="text-[20px] font-bold text-white">Removed from live</h2>
            <p className="text-[14px] text-white/65 mt-1.5 max-w-xs">
              The broadcaster or a moderator removed you from this live stream.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 h-11 px-8 rounded-full bg-white/15 hover:bg-white/25 text-white text-[14px] font-semibold"
            >
              Close
            </button>
          </div>
        )}

        {phase === "error" && (
          <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#0B0C10]/96 px-6 text-center">
            <div className="w-14 h-14 rounded-full bg-rose-500/20 text-rose-300 flex items-center justify-center mb-4">
              <i className="fas fa-exclamation-triangle text-[22px]" />
            </div>
            <h2 className="text-[20px] font-bold text-white">Unable to open live</h2>
            <p className="text-[14px] text-white/65 mt-1.5 max-w-xs">
              {errorText || "Please check your camera permissions and internet connection."}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 h-11 px-8 rounded-full bg-white/15 hover:bg-white/25 text-white text-[14px] font-semibold"
            >
              Close
            </button>
          </div>
        )}

        {phase === "ended" && isHostMode && endedSummary && (
          <LiveEndedSummarySheet
            title={endedSummary.title}
            durationSec={endedSummary.durationSec}
            peakViewers={endedSummary.peakViewers}
            likesCount={endedSummary.likesCount}
            commentsCount={endedSummary.commentsCount}
            uploadState={uploadState}
            uploadError={uploadError}
            recordingUrl={recordingUrl}
            onShareToFeed={onShareReplayToFeed ? handleShareReplay : undefined}
            sharedToFeed={sharedToFeed}
            onClose={onClose}
          />
        )}

        {phase === "ended" && !isHostMode && (
          <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-[#0B0C10]/96 px-6 text-center">
            {hostAvatar ? (
              <img
                src={hostAvatar}
                alt={hostName}
                referrerPolicy="no-referrer"
                className="w-20 h-20 rounded-full object-cover border border-white/20 mb-4"
              />
            ) : (
              <div className="w-20 h-20 rounded-full bg-white/15 text-white text-[24px] font-bold flex items-center justify-center mb-4">
                {getInitials(hostName)}
              </div>
            )}
            <h2 className="text-[22px] font-bold text-white">Live ended</h2>
            <p className="text-[14px] text-white/65 mt-1 max-w-xs">
              {hostName}'s live broadcast has finished.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 h-11 px-8 rounded-full bg-white/15 hover:bg-white/25 text-white text-[14px] font-semibold"
            >
              Back to feed
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
