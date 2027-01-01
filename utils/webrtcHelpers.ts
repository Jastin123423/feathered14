// utils/webrtcHelpers.ts
// Shared WebRTC utilities for direct-first calling with automatic, cost-minimized
// Cloudflare TURN fallback:
// - Stage 1 (initial connect): STUN-only (zero TURN credentials requested, zero relay bytes).
// - Stage 2 (fallback on direct failure): Authenticated short-lived Cloudflare TURN credentials
//   reused across retries/network switches, UDP -> TCP -> TLS order, adaptive video bitrate cap.
// - Includes safe connection-path stats inspection and synthesized Web Audio ringtone.
import {
  getCallQualityPreference,
  getOptimizedVideoConstraints,
  type CallQualityMode,
} from "./adaptiveCallQuality";

export const DEFAULT_RTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  { urls: ["stun:stun2.l.google.com:19302", "stun:stun3.l.google.com:19302"] },
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] },
  { urls: "stun:global.stun.twilio.com:3478" },
];

type TurnCacheEntry = {
  userId: number;
  config: RTCConfiguration;
  expiresAt: number;
  transports: { udp: boolean; tcp: boolean; tls: boolean };
};

let cachedTurnConfig: TurnCacheEntry | null = null;
let inFlightTurnFetch: Promise<{
  config: RTCConfiguration;
  hasTurn: boolean;
  reused: boolean;
  transports: { udp: boolean; tcp: boolean; tls: boolean };
}> | null = null;

// Minimum safety margin before credential expiry
const TURN_CACHE_SAFETY_MS = 120_000;

export function getFallbackRTCConfig(): RTCConfiguration {
  return {
    iceServers: DEFAULT_RTC_ICE_SERVERS,
    iceCandidatePoolSize: 2,
    bundlePolicy: "max-bundle",
    rtcpMuxPolicy: "require",
    iceTransportPolicy: "all",
  };
}

/**
 * Stage 1: Direct-first configuration (STUN-only).
 * Never mints TURN credentials during initial call setup so same-Wi-Fi and
 * standard P2P calls consume zero Cloudflare TURN bandwidth.
 */
export async function fetchRTCConfiguration(
  _apiBase = ""
): Promise<{ config: RTCConfiguration; hasTurn: boolean }> {
  return { config: getFallbackRTCConfig(), hasTurn: false };
}

/**
 * Stage 2: Fetch short-lived Cloudflare TURN credentials ONLY after direct P2P fails.
 * Reuses valid unexpired credentials and deduplicates concurrent requests.
 */
export async function fetchTurnRTCConfiguration(args: {
  userId: number;
  callId?: string;
  callMode?: "voice" | "video";
  apiBase?: string;
}): Promise<{
  config: RTCConfiguration;
  hasTurn: boolean;
  reused: boolean;
  transports: { udp: boolean; tcp: boolean; tls: boolean };
}> {
  const now = Date.now();
  if (
    cachedTurnConfig &&
    cachedTurnConfig.userId === args.userId &&
    cachedTurnConfig.expiresAt - TURN_CACHE_SAFETY_MS > now
  ) {
    return {
      config: cachedTurnConfig.config,
      hasTurn: true,
      reused: true,
      transports: cachedTurnConfig.transports,
    };
  }

  if (inFlightTurnFetch) {
    return inFlightTurnFetch;
  }

  const apiBase = args.apiBase || "";
  const params = new URLSearchParams({ mode: "turn" });
  if (args.callId) params.set("call_id", args.callId);
  if (args.callMode) params.set("call_mode", args.callMode);

  const reqPromise = (async () => {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 6000);
      const res = await fetch(`${apiBase}/api/calls/ice-servers?${params.toString()}`, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "x-user-id": String(args.userId || 0),
        },
      });
      window.clearTimeout(timer);

      if (res.ok) {
        const data: any = await res.json().catch(() => null);
        const list = Array.isArray(data?.iceServers) ? data.iceServers : [];
        const hasTurn = Boolean(data?.has_turn) && list.some((s: any) => {
          const urls = Array.isArray(s?.urls) ? s.urls : [s?.urls];
          return urls.some((u: any) => /^turns?:/i.test(String(u || "")));
        });

        if (list.length > 0 && hasTurn) {
          const ttlSec = Math.max(300, Number(data?.ttl) || 1800);
          const expiresAt = data?.expires_at
            ? new Date(data.expires_at).getTime()
            : Date.now() + ttlSec * 1000;
          const transports = {
            udp: Boolean(data?.transports?.udp),
            tcp: Boolean(data?.transports?.tcp),
            tls: Boolean(data?.transports?.tls),
          };
          const config: RTCConfiguration = {
            iceServers: list,
            // Keep candidate pool minimal to avoid unused relay allocations
            iceCandidatePoolSize: 2,
            bundlePolicy: "max-bundle",
            rtcpMuxPolicy: "require",
            // Keep "all" so ICE still selects direct P2P whenever reachable
            iceTransportPolicy: "all",
          };
          if (Number.isFinite(expiresAt) && expiresAt > Date.now() + TURN_CACHE_SAFETY_MS) {
            cachedTurnConfig = { userId: args.userId, config, expiresAt, transports };
          }
          return {
            config,
            hasTurn: true,
            reused: Boolean(data?.cached),
            transports,
          };
        }
      }
    } catch {
      // Fall back to STUN-only if TURN credential endpoint is unreachable
    } finally {
      inFlightTurnFetch = null;
    }

    return {
      config: getFallbackRTCConfig(),
      hasTurn: false,
      reused: false,
      transports: { udp: false, tcp: false, tls: false },
    };
  })();

  inFlightTurnFetch = reqPromise;
  return reqPromise;
}

export type ConnectionPathStats = {
  connectionType: "direct" | "relay" | "unknown";
  candidateType: "host" | "srflx" | "prflx" | "relay" | "unknown";
  protocol: "udp" | "tcp" | "tls" | "unknown";
  bytesSent: number;
  bytesReceived: number;
};

/**
 * Inspects WebRTC stats to determine whether the active media path is
 * direct P2P (host/srflx/prflx) or relayed through TURN, plus byte totals.
 * Never reads or returns media content, IPs, or credentials.
 */
export async function inspectPeerConnectionStats(
  pc: RTCPeerConnection
): Promise<ConnectionPathStats> {
  const empty: ConnectionPathStats = {
    connectionType: "unknown",
    candidateType: "unknown",
    protocol: "unknown",
    bytesSent: 0,
    bytesReceived: 0,
  };

  try {
    const stats = await pc.getStats();
    let selectedPairId = "";
    let activePair: any = null;
    const candidates = new Map<string, any>();

    stats.forEach((report: any) => {
      if (report.type === "transport" && report.selectedCandidatePairId) {
        selectedPairId = report.selectedCandidatePairId;
      } else if (report.type === "local-candidate" || report.type === "remote-candidate") {
        candidates.set(report.id, report);
      }
    });

    if (selectedPairId) {
      activePair = stats.get(selectedPairId) || null;
    }

    if (!activePair) {
      stats.forEach((report: any) => {
        if (
          report.type === "candidate-pair" &&
          report.state === "succeeded" &&
          (report.nominated || !activePair)
        ) {
          activePair = report;
        }
      });
    }

    if (!activePair) return empty;

    const local = candidates.get(activePair.localCandidateId);
    const remote = candidates.get(activePair.remoteCandidateId);
    const localType = String(local?.candidateType || "").toLowerCase();
    const remoteType = String(remote?.candidateType || "").toLowerCase();

    const isRelay = localType === "relay" || remoteType === "relay";
    let candidateType: ConnectionPathStats["candidateType"] = "unknown";
    if (isRelay) candidateType = "relay";
    else if (localType === "host" && remoteType === "host") candidateType = "host";
    else if (localType === "srflx" || remoteType === "srflx") candidateType = "srflx";
    else if (localType === "prflx" || remoteType === "prflx") candidateType = "prflx";
    else if (localType === "host" || remoteType === "host") candidateType = "host";

    const rawProto = String(
      (isRelay ? local?.relayProtocol || remote?.relayProtocol : "") ||
        local?.protocol ||
        remote?.protocol ||
        ""
    ).toLowerCase();
    const protocol: ConnectionPathStats["protocol"] =
      rawProto === "tls" || rawProto === "tcp" || rawProto === "udp"
        ? (rawProto as "udp" | "tcp" | "tls")
        : "unknown";

    return {
      connectionType: local || remote ? (isRelay ? "relay" : "direct") : "unknown",
      candidateType,
      protocol,
      bytesSent: Math.max(0, Math.floor(Number(activePair.bytesSent) || 0)),
      bytesReceived: Math.max(0, Math.floor(Number(activePair.bytesReceived) || 0)),
    };
  } catch {
    return empty;
  }
}

/**
 * Minimizes TURN relay bandwidth by gently capping outgoing video bitrate
 * when a call is routed through TURN, while preserving full quality on direct P2P.
 */
export async function applyVideoBitrateCap(
  pc: RTCPeerConnection,
  isRelay: boolean
): Promise<void> {
  try {
    const sender = pc.getSenders().find((s) => s.track?.kind === "video");
    if (!sender || typeof sender.getParameters !== "function") return;
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    const targetMaxBitrate = isRelay ? 450_000 : 1_500_000;
    const targetMaxFramerate = isRelay ? 24 : 30;
    let changed = false;

    for (const enc of params.encodings) {
      if (enc.maxBitrate !== targetMaxBitrate) {
        enc.maxBitrate = targetMaxBitrate;
        changed = true;
      }
      if (enc.maxFramerate !== targetMaxFramerate) {
        enc.maxFramerate = targetMaxFramerate;
        changed = true;
      }
    }

    if (changed) {
      await sender.setParameters(params);
    }
  } catch {
    // Ignore on browsers that do not support dynamic sender parameter updates
  }
}

export type CallUsageReport = {
  call_id: string;
  event: "connected" | "path_changed" | "ended";
  call_mode: "voice" | "video";
  connection_type: "direct" | "relay" | "failed" | "unknown";
  candidate_type: "host" | "srflx" | "prflx" | "relay" | "unknown";
  protocol: "udp" | "tcp" | "tls" | "unknown";
  turn_fallback_used: boolean;
  duration_sec?: number;
  bytes_sent?: number;
  bytes_received?: number;
  relay_bytes_sent?: number;
  relay_bytes_received?: number;
  ice_restarts?: number;
};

/**
 * Non-blocking telemetry report to /api/calls/metrics for direct vs TURN cost tracking.
 * Uses keepalive so end-of-call stats still flush if the user closes the page.
 */
export function reportCallUsage(
  payload: CallUsageReport,
  userId: number,
  apiBase = ""
): void {
  if (!userId || !payload.call_id) return;
  try {
    fetch(`${apiBase}/api/calls/metrics`, {
      method: "POST",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        "x-user-id": String(userId),
      },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch {
    // Never interrupt the call for metrics failures
  }
}

/**
 * Request local audio/video with echo cancellation, noise suppression,
 * and automatic graceful fallback if a camera is unavailable or busy.
 */
export async function getCallMediaStream(
  mode: "voice" | "video",
  facingMode: "user" | "environment" = "user",
  qualityMode: CallQualityMode = getCallQualityPreference()
): Promise<{ stream: MediaStream; videoEnabled: boolean }> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera/microphone access is not supported in this browser.");
  }

  const audioConstraints: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  };

  if (mode === "voice") {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
      video: false,
    });
    return { stream, videoEnabled: false };
  }

  // Capture at the resolution/frame-rate matching the user's quality preference & network hints
  const videoAttempts = getOptimizedVideoConstraints(qualityMode, facingMode);

  for (const video of videoAttempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video,
      });
      return { stream, videoEnabled: stream.getVideoTracks().length > 0 };
    } catch (err: any) {
      if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
        throw new Error("Please allow camera and microphone permissions to start the call.");
      }
    }
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
      video: true,
    });
    return { stream, videoEnabled: stream.getVideoTracks().length > 0 };
  } catch (err: any) {
    if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
      throw new Error("Please allow camera and microphone permissions to start the call.");
    }
    const audioOnly = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
      video: false,
    });
    return { stream: audioOnly, videoEnabled: false };
  }
}

/**
 * Reliable, zero-asset synthesized ringtone using Web Audio API.
 */
export class CallRingtone {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private timer: number | null = null;
  private active = false;

  start(kind: "incoming" | "outgoing") {
    this.stop();
    this.active = true;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      this.osc = osc;
      this.gain = gain;

      osc.type = "sine";
      osc.frequency.value = kind === "incoming" ? 523.25 : 440;
      gain.gain.value = 0.0001;

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();

      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }

      let step = 0;
      const tick = () => {
        if (!this.active || !this.gain || !this.ctx || !this.osc) return;
        const t = this.ctx.currentTime;
        if (kind === "incoming") {
          const phase = step % 4;
          if (phase === 0) {
            this.osc.frequency.setValueAtTime(523.25, t);
            this.gain.gain.setTargetAtTime(0.055, t, 0.025);
          } else if (phase === 1) {
            this.osc.frequency.setValueAtTime(659.25, t);
            this.gain.gain.setTargetAtTime(0.055, t, 0.025);
          } else {
            this.gain.gain.setTargetAtTime(0.0001, t, 0.03);
          }
          step += 1;
          this.timer = window.setTimeout(tick, phase === 3 ? 1100 : 320);
        } else {
          const on = step % 2 === 0;
          this.gain.gain.setTargetAtTime(on ? 0.035 : 0.0001, t, 0.03);
          step += 1;
          this.timer = window.setTimeout(tick, on ? 1000 : 2000);
        }
      };

      tick();
    } catch {
      // Autoplay blocked or AudioContext unavailable
    }
  }

  stop() {
    this.active = false;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      this.osc?.stop();
    } catch {}
    try {
      this.osc?.disconnect();
      this.gain?.disconnect();
    } catch {}
    this.osc = null;
    this.gain = null;
    try {
      this.ctx?.close();
    } catch {}
    this.ctx = null;
  }
}

export function isNetworkUnreachableError(err: any): boolean {
  const msg = String(err?.message || "").toLowerCase();
  return msg.includes("failed to fetch") || msg.includes("network") || msg.includes("timeout");
}
