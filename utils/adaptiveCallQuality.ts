// utils/adaptiveCallQuality.ts
// Adaptive bitrate, dynamic video quality controller, Opus audio priority,
// hardware-friendly codec preference, and Data Saver preferences for WebRTC calls.

export type CallQualityMode = "auto" | "data_saver" | "balanced" | "high";

export type QualityTierId = "ultra_low" | "low" | "moderate" | "good" | "excellent";

export type VideoQualityTier = {
  index: number;
  id: QualityTierId;
  label: string;
  targetWidth: number;
  targetHeight: number;
  maxFramerate: number;
  maxBitrate: number; // bps
  audioMaxBitrate: number; // bps
  degradationPreference: RTCDegradationPreference;
  videoPriority: "low" | "medium" | "high";
};

export const VIDEO_QUALITY_TIERS: readonly VideoQualityTier[] = [
  {
    index: 0,
    id: "ultra_low",
    label: "144p",
    targetWidth: 256,
    targetHeight: 144,
    maxFramerate: 12,
    maxBitrate: 90_000,
    audioMaxBitrate: 16_000,
    degradationPreference: "balanced",
    videoPriority: "low",
  },
  {
    index: 1,
    id: "low",
    label: "240p",
    targetWidth: 426,
    targetHeight: 240,
    maxFramerate: 15,
    maxBitrate: 180_000,
    audioMaxBitrate: 20_000,
    degradationPreference: "balanced",
    videoPriority: "low",
  },
  {
    index: 2,
    id: "moderate",
    label: "360p",
    targetWidth: 640,
    targetHeight: 360,
    maxFramerate: 20,
    maxBitrate: 380_000,
    audioMaxBitrate: 28_000,
    degradationPreference: "balanced",
    videoPriority: "medium",
  },
  {
    index: 3,
    id: "good",
    label: "480p",
    targetWidth: 854,
    targetHeight: 480,
    maxFramerate: 24,
    maxBitrate: 650_000,
    audioMaxBitrate: 32_000,
    degradationPreference: "balanced",
    videoPriority: "medium",
  },
  {
    index: 4,
    id: "excellent",
    label: "720p",
    targetWidth: 1280,
    targetHeight: 720,
    maxFramerate: 30,
    maxBitrate: 1_400_000,
    audioMaxBitrate: 48_000,
    degradationPreference: "maintain-resolution",
    videoPriority: "medium",
  },
] as const;

export const CALL_QUALITY_MODE_INFO: Record<
  CallQualityMode,
  { label: string; description: string; maxTier: number; opusMaxBps: number }
> = {
  auto: {
    label: "Automatic",
    description: "Adapts video quality to your network",
    maxTier: 4,
    opusMaxBps: 32_000,
  },
  data_saver: {
    label: "Data Saver",
    description: "Up to 240p · Lowest mobile data use",
    maxTier: 1,
    opusMaxBps: 20_000,
  },
  balanced: {
    label: "Balanced",
    description: "Up to 480p · Smooth quality & data balance",
    maxTier: 3,
    opusMaxBps: 32_000,
  },
  high: {
    label: "High Quality",
    description: "Up to 720p · Best video on strong Wi-Fi",
    maxTier: 4,
    opusMaxBps: 48_000,
  },
};

const PREF_STORAGE_KEY = "feathered_call_quality_mode";

export function getCallQualityPreference(): CallQualityMode {
  try {
    const raw = localStorage.getItem(PREF_STORAGE_KEY);
    if (raw === "auto" || raw === "data_saver" || raw === "balanced" || raw === "high") {
      return raw;
    }
  } catch {}
  return "auto";
}

export function setCallQualityPreference(mode: CallQualityMode): void {
  try {
    localStorage.setItem(PREF_STORAGE_KEY, mode);
  } catch {}
}

/**
 * Inspects optional Network Information API hints (Android Chrome/WebView)
 * strictly as a starting-point heuristic before live WebRTC stats arrive.
 */
function getInitialTierForMode(mode: CallQualityMode, isRelay = false): number {
  const modeMax = CALL_QUALITY_MODE_INFO[mode].maxTier;
  const relayCap = mode === "high" ? 3 : mode === "data_saver" ? 1 : 2;
  const cap = isRelay ? Math.min(modeMax, relayCap) : modeMax;

  if (mode === "data_saver") return Math.min(1, cap);
  if (mode === "balanced") return Math.min(2, cap);
  if (mode === "high") return Math.min(3, cap);

  // Automatic mode: honor OS saveData & coarse connection hints for safe start
  try {
    const conn: any = (navigator as any)?.connection;
    if (conn) {
      if (conn.saveData) return Math.min(1, cap);
      const eff = String(conn.effectiveType || "").toLowerCase();
      if (eff === "slow-2g" || eff === "2g") return 0;
      if (eff === "3g") return Math.min(1, cap);
      if (eff === "4g" && !isRelay) {
        const down = Number(conn.downlink || 0);
        if (down >= 10) return Math.min(3, cap);
        return Math.min(2, cap);
      }
    }
  } catch {}

  // Default safe start: 360p/20fps (ramps up quickly on strong Wi-Fi)
  return Math.min(2, cap);
}

/**
 * Selects efficient camera capture constraints matching the user's preference
 * so mobile devices never capture/encode unnecessary 1080p frames.
 */
export function getOptimizedVideoConstraints(
  mode: CallQualityMode,
  facingMode: "user" | "environment"
): MediaTrackConstraints[] {
  let effectiveCap: "low" | "medium" | "high" = "medium";
  if (mode === "data_saver") {
    effectiveCap = "low";
  } else if (mode === "high") {
    effectiveCap = "high";
  } else if (mode === "auto") {
    try {
      const conn: any = (navigator as any)?.connection;
      if (conn?.saveData || conn?.effectiveType === "2g" || conn?.effectiveType === "slow-2g" || conn?.effectiveType === "3g") {
        effectiveCap = "low";
      } else if (conn?.type === "wifi" || conn?.type === "ethernet" || Number(conn?.downlink || 0) >= 8) {
        effectiveCap = "high";
      }
    } catch {}
  }

  if (effectiveCap === "low") {
    return [
      {
        facingMode,
        width: { ideal: 426, max: 640 },
        height: { ideal: 240, max: 480 },
        frameRate: { ideal: 15, max: 20 },
      },
      { facingMode, width: { ideal: 320 }, height: { ideal: 240 } },
      { facingMode },
    ];
  }

  if (effectiveCap === "high") {
    return [
      {
        facingMode,
        width: { ideal: 1280, max: 1280 },
        height: { ideal: 720, max: 720 },
        frameRate: { ideal: 30, max: 30 },
      },
      {
        facingMode,
        width: { ideal: 854, max: 1280 },
        height: { ideal: 480, max: 720 },
        frameRate: { ideal: 24, max: 30 },
      },
      { facingMode },
    ];
  }

  // Balanced / default mobile-friendly capture (480p max saves CPU, battery & data)
  return [
    {
      facingMode,
      width: { ideal: 640, max: 854 },
      height: { ideal: 480, max: 480 },
      frameRate: { ideal: 24, max: 24 },
    },
    {
      facingMode,
      width: { ideal: 640 },
      height: { ideal: 360 },
      frameRate: { ideal: 20, max: 24 },
    },
    { facingMode },
  ];
}

/**
 * Prioritizes hardware-accelerated, battery-efficient video codecs supported by both peers.
 * Order: H.264 (universal HW acceleration on Android/iOS/desktop) -> VP8 -> VP9 -> AV1.
 * Never removes codecs from negotiation so compatibility is preserved.
 */
export function applyPreferredVideoCodecs(pc: RTCPeerConnection): void {
  try {
    if (typeof RTCRtpSender === "undefined" || !RTCRtpSender.getCapabilities) return;
    const caps = RTCRtpSender.getCapabilities("video");
    if (!caps?.codecs?.length) return;

    const codecRank = (mimeType: string, sdpFmtpLine?: string): number => {
      const m = mimeType.toLowerCase();
      if (m === "video/h264") {
        // Favor Constrained Baseline (42e01f) for broad Android/iOS HW compatibility
        return sdpFmtpLine && /profile-level-id=42e0/i.test(sdpFmtpLine) ? 0 : 1;
      }
      if (m === "video/vp8") return 2;
      if (m === "video/vp9") return 3;
      if (m === "video/av1") return 4;
      // Auxiliary FEC/retransmission codecs stay after primary video codecs
      if (m === "video/rtx" || m === "video/red" || m === "video/ulpfec") return 9;
      return 8;
    };

    const sorted = [...caps.codecs].sort(
      (a, b) => codecRank(a.mimeType, a.sdpFmtpLine) - codecRank(b.mimeType, b.sdpFmtpLine)
    );

    pc.getTransceivers().forEach((tr) => {
      const kind = tr.sender?.track?.kind || tr.receiver?.track?.kind;
      if (kind === "video" && typeof tr.setCodecPreferences === "function") {
        try {
          tr.setCodecPreferences(sorted);
        } catch {}
      }
    });
  } catch {
    // Ignore on older browsers that don't support setCodecPreferences
  }
}

/**
 * Configures Opus SDP parameters for maximum voice reliability & lowest data usage:
 * - usedtx=1 (saves bandwidth during silence)
 * - useinbandfec=1 (recovers from packet loss)
 * - stereo=0 / sprop-stereo=0 (mono voice)
 * - maxaveragebitrate tuned per call quality mode
 * - cbr=0 (variable bitrate)
 */
export function optimizeOpusSdp(sdp: string, mode: CallQualityMode): string {
  if (!sdp || typeof sdp !== "string") return sdp;
  const targetBps = CALL_QUALITY_MODE_INFO[mode]?.opusMaxBps || 32_000;

  try {
    const lines = sdp.split(/\r?\n/);
    const opusPts = new Set<string>();

    for (const line of lines) {
      const match = line.match(/^a=rtpmap:(\d+)\s+opus\/48000(?:\/2)?/i);
      if (match) opusPts.add(match[1]);
    }
    if (opusPts.size === 0) return sdp;

    const updatedParams: Record<string, string> = {
      minptime: "10",
      useinbandfec: "1",
      usedtx: "1",
      stereo: "0",
      "sprop-stereo": "0",
      cbr: "0",
      maxaveragebitrate: String(targetBps),
    };

    const mergeFmtp = (existing: string): string => {
      const map = new Map<string, string>();
      existing
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean)
        .forEach((p) => {
          const idx = p.indexOf("=");
          if (idx > 0) map.set(p.slice(0, idx).trim().toLowerCase(), p.slice(idx + 1).trim());
        });
      for (const [k, v] of Object.entries(updatedParams)) {
        map.set(k, v);
      }
      return Array.from(map.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join(";");
    };

    const seenFmtp = new Set<string>();
    const out: string[] = [];

    for (const line of lines) {
      const fmtpMatch = line.match(/^a=fmtp:(\d+)\s+(.*)$/i);
      if (fmtpMatch && opusPts.has(fmtpMatch[1])) {
        seenFmtp.add(fmtpMatch[1]);
        out.push(`a=fmtp:${fmtpMatch[1]} ${mergeFmtp(fmtpMatch[2])}`);
        continue;
      }
      out.push(line);
      const rtpmapMatch = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
      if (rtpmapMatch && !seenFmtp.has(rtpmapMatch[1])) {
        // Defer adding fmtp only if not already present later
      }
    }

    // Add fmtp lines for any Opus PT that lacked one
    const missing = Array.from(opusPts).filter((pt) => !seenFmtp.has(pt));
    if (missing.length > 0) {
      const withMissing: string[] = [];
      for (const line of out) {
        withMissing.push(line);
        const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
        if (m && missing.includes(m[1])) {
          withMissing.push(`a=fmtp:${m[1]} ${mergeFmtp("")}`);
        }
      }
      return withMissing.join("\r\n");
    }

    return out.join("\r\n");
  } catch {
    return sdp;
  }
}

/**
 * Ensures audio sender always receives priority over video on congested networks.
 */
export async function applyAudioSenderPriority(
  pc: RTCPeerConnection,
  maxBitrateBps: number
): Promise<void> {
  try {
    const sender = pc.getSenders().find((s) => s.track?.kind === "audio");
    if (!sender || typeof sender.getParameters !== "function") return;
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    let changed = false;
    for (const enc of params.encodings) {
      if (enc.maxBitrate !== maxBitrateBps) {
        enc.maxBitrate = maxBitrateBps;
        changed = true;
      }
      if ((enc as any).priority !== "high") {
        (enc as any).priority = "high";
        changed = true;
      }
      if ((enc as any).networkPriority !== "high") {
        (enc as any).networkPriority = "high";
        changed = true;
      }
    }
    if (changed) {
      await sender.setParameters(params);
    }
  } catch {}
}

/**
 * Applies resolution scaling, frame rate, bitrate, and priority to the outgoing
 * video sender without renegotiation. Also pauses video transmission (active=false)
 * when the camera is off or when extreme congestion requires audio-only preservation.
 */
export async function applyVideoSenderTier(
  pc: RTCPeerConnection,
  tier: VideoQualityTier,
  active: boolean
): Promise<void> {
  try {
    const sender = pc.getSenders().find((s) => s.track?.kind === "video");
    if (!sender || typeof sender.getParameters !== "function") return;
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }

    // Dynamically compute scale factor from actual captured track dimensions
    const settings = sender.track?.getSettings?.() || {};
    const srcW = Number(settings.width || 0);
    const srcH = Number(settings.height || 0);
    let scale = 1;
    if (srcW > 0 && srcH > 0) {
      const longSide = Math.max(srcW, srcH);
      const shortSide = Math.min(srcW, srcH);
      const targetLong = Math.max(tier.targetWidth, tier.targetHeight);
      const targetShort = Math.min(tier.targetWidth, tier.targetHeight);
      const ratio = Math.max(longSide / targetLong, shortSide / targetShort);
      scale = ratio > 1.08 ? Math.min(8, Number(ratio.toFixed(2))) : 1;
    }

    let changed = false;
    if ((params as any).degradationPreference !== tier.degradationPreference) {
      (params as any).degradationPreference = tier.degradationPreference;
      changed = true;
    }

    for (const enc of params.encodings) {
      if (enc.active !== active) {
        enc.active = active;
        changed = true;
      }
      if (active) {
        if (enc.maxBitrate !== tier.maxBitrate) {
          enc.maxBitrate = tier.maxBitrate;
          changed = true;
        }
        if (enc.maxFramerate !== tier.maxFramerate) {
          enc.maxFramerate = tier.maxFramerate;
          changed = true;
        }
        if (enc.scaleResolutionDownBy !== scale) {
          enc.scaleResolutionDownBy = scale;
          changed = true;
        }
        if ((enc as any).priority !== tier.videoPriority) {
          (enc as any).priority = tier.videoPriority;
          changed = true;
        }
        if ((enc as any).networkPriority !== tier.videoPriority) {
          (enc as any).networkPriority = tier.videoPriority;
          changed = true;
        }
      }
    }

    if (changed) {
      await sender.setParameters(params);
    }
  } catch {}
}

export type NetworkHealthSample = {
  availableOutgoingBitrateBps: number | null;
  packetLossPct: number;
  rttMs: number;
  jitterMs: number;
  framesDroppedDelta: number;
  framesPerSecond: number | null;
  qualityLimitationReason: string;
  actualVideoBitrateBps: number;
  actualAudioBitrateBps: number;
};

export type QualityDecision = {
  nextTier: number;
  pauseVideoForAudio: boolean;
  reason: "initial" | "degrade" | "recover" | "audio_priority_pause" | "audio_priority_resume" | "hold";
};

/**
 * Pure decision helper (easy to unit test) that evaluates smoothed network metrics
 * and returns gradual, flicker-free tier adjustments.
 */
export function evaluateAdaptiveQualityStep(input: {
  currentTier: number;
  minTier: number;
  maxTier: number;
  isVideoPausedForAudio: boolean;
  sample: NetworkHealthSample;
  badStreak: number;
  goodStreak: number;
  msSinceLastChange: number;
  allowVideoPause: boolean;
}): QualityDecision & { nextBadStreak: number; nextGoodStreak: number } {
  const {
    currentTier,
    minTier,
    maxTier,
    isVideoPausedForAudio,
    sample,
    msSinceLastChange,
    allowVideoPause,
  } = input;

  const bps = sample.availableOutgoingBitrateBps;
  const loss = sample.packetLossPct;
  const rtt = sample.rttMs;
  const jitter = sample.jitterMs;
  const cpuLimited = sample.qualityLimitationReason === "cpu";
  const bwLimited = sample.qualityLimitationReason === "bandwidth";

  const severe =
    loss >= 12 ||
    rtt >= 650 ||
    jitter >= 80 ||
    (bps !== null && bps > 0 && bps < 110_000);

  const extreme =
    loss >= 18 ||
    rtt >= 900 ||
    (bps !== null && bps > 0 && bps < 55_000);

  const tier = VIDEO_QUALITY_TIERS[currentTier] || VIDEO_QUALITY_TIERS[2];
  const degraded =
    severe ||
    loss >= 5 ||
    rtt >= 350 ||
    jitter >= 45 ||
    cpuLimited ||
    (bwLimited && currentTier > minTier) ||
    sample.framesDroppedDelta >= 8 ||
    (bps !== null && bps > 0 && bps < tier.maxBitrate * 0.85);

  const nextTierCfg = VIDEO_QUALITY_TIERS[Math.min(maxTier, currentTier + 1)];
  const healthyForUpgrade =
    !degraded &&
    !bwLimited &&
    !cpuLimited &&
    loss < 2 &&
    rtt < 220 &&
    jitter < 30 &&
    sample.framesDroppedDelta <= 2 &&
    (bps === null || bps === 0 || bps >= nextTierCfg.maxBitrate * 1.25);

  let badStreak = degraded ? input.badStreak + 1 : 0;
  let goodStreak = healthyForUpgrade ? input.goodStreak + 1 : 0;

  // Handle video paused due to extreme congestion (preserve audio first)
  if (isVideoPausedForAudio) {
    const recoveredEnoughForVideo =
      loss < 5 &&
      rtt < 380 &&
      (bps === null || bps === 0 || bps >= 140_000);
    if (recoveredEnoughForVideo) {
      goodStreak = input.goodStreak + 1;
      if (goodStreak >= 3 && msSinceLastChange >= 6000) {
        return {
          nextTier: minTier,
          pauseVideoForAudio: false,
          reason: "audio_priority_resume",
          nextBadStreak: 0,
          nextGoodStreak: 0,
        };
      }
    } else {
      goodStreak = 0;
    }
    return {
      nextTier: minTier,
      pauseVideoForAudio: true,
      reason: "hold",
      nextBadStreak: badStreak,
      nextGoodStreak: goodStreak,
    };
  }

  // Clamp if preference or relay cap changed downward
  if (currentTier > maxTier) {
    return {
      nextTier: maxTier,
      pauseVideoForAudio: false,
      reason: "degrade",
      nextBadStreak: 0,
      nextGoodStreak: 0,
    };
  }

  // If already at minimum tier and extreme congestion persists, pause video to protect audio
  if (allowVideoPause && currentTier === minTier && extreme && badStreak >= 2) {
    return {
      nextTier: minTier,
      pauseVideoForAudio: true,
      reason: "audio_priority_pause",
      nextBadStreak: 0,
      nextGoodStreak: 0,
    };
  }

  // Step down gradually (immediate on severe congestion, otherwise after 2 consecutive bad samples)
  if (currentTier > minTier && ((severe && msSinceLastChange >= 2500) || (badStreak >= 2 && msSinceLastChange >= 4000))) {
    const drop = severe && currentTier - minTier >= 2 ? 2 : 1;
    return {
      nextTier: Math.max(minTier, currentTier - drop),
      pauseVideoForAudio: false,
      reason: "degrade",
      nextBadStreak: 0,
      nextGoodStreak: 0,
    };
  }

  // Step up slowly to prevent rapid quality fluctuations
  if (currentTier < maxTier && goodStreak >= 4 && msSinceLastChange >= 12_000) {
    return {
      nextTier: Math.min(maxTier, currentTier + 1),
      pauseVideoForAudio: false,
      reason: "recover",
      nextBadStreak: 0,
      nextGoodStreak: 0,
    };
  }

  return {
    nextTier: currentTier,
    pauseVideoForAudio: false,
    reason: "hold",
    nextBadStreak: badStreak,
    nextGoodStreak: goodStreak,
  };
}

export type AdaptiveSnapshot = {
  mode: CallQualityMode;
  tierId: QualityTierId;
  tierLabel: string;
  targetFps: number;
  maxBitrateBps: number;
  actualVideoBitrateBps: number;
  actualAudioBitrateBps: number;
  availableOutgoingBitrateBps: number | null;
  packetLossPct: number;
  rttMs: number;
  jitterMs: number;
  framesDropped: number;
  qualityLimitationReason: string;
  videoPausedForAudio: boolean;
  isRelay: boolean;
};

type PrevStatsSample = {
  ts: number;
  videoBytesSent: number;
  audioBytesSent: number;
  packetsSent: number;
  packetsLost: number;
  packetsRecv: number;
  framesDropped: number;
};

/**
 * Manages continuous WebRTC stats monitoring and smooth adaptive quality control
 * for a single active RTCPeerConnection.
 */
export class AdaptiveQualityController {
  private pc: RTCPeerConnection;
  private callMode: "voice" | "video";
  private qualityMode: CallQualityMode;
  private isRelay = false;
  private camEnabled = true;
  private currentTier: number;
  private videoPausedForAudio = false;
  private badStreak = 0;
  private goodStreak = 0;
  private lastChangeAt = 0;
  private timer: number | null = null;
  private prev: PrevStatsSample | null = null;
  private smoothedLoss = 0;
  private smoothedRtt = 0;
  private smoothedJitter = 0;
  private smoothedAvailBps: number | null = null;
  private lastSnapshot: AdaptiveSnapshot;
  private onStatusChange?: (status: { videoPausedForAudio: boolean; tierLabel: string }) => void;

  constructor(opts: {
    pc: RTCPeerConnection;
    callMode: "voice" | "video";
    qualityMode: CallQualityMode;
    camEnabled: boolean;
    onStatusChange?: (status: { videoPausedForAudio: boolean; tierLabel: string }) => void;
  }) {
    this.pc = opts.pc;
    this.callMode = opts.callMode;
    this.qualityMode = opts.qualityMode;
    this.camEnabled = opts.camEnabled;
    this.onStatusChange = opts.onStatusChange;
    this.currentTier = getInitialTierForMode(opts.qualityMode, false);

    const t = VIDEO_QUALITY_TIERS[this.currentTier];
    this.lastSnapshot = {
      mode: this.qualityMode,
      tierId: t.id,
      tierLabel: t.label,
      targetFps: t.maxFramerate,
      maxBitrateBps: t.maxBitrate,
      actualVideoBitrateBps: 0,
      actualAudioBitrateBps: 0,
      availableOutgoingBitrateBps: null,
      packetLossPct: 0,
      rttMs: 0,
      jitterMs: 0,
      framesDropped: 0,
      qualityLimitationReason: "none",
      videoPausedForAudio: false,
      isRelay: false,
    };
  }

  private getMaxTier(): number {
    const modeMax = CALL_QUALITY_MODE_INFO[this.qualityMode].maxTier;
    const relayCap = this.qualityMode === "high" ? 3 : this.qualityMode === "data_saver" ? 1 : 2;
    return this.isRelay ? Math.min(modeMax, relayCap) : modeMax;
  }

  async applyCurrent(): Promise<void> {
    const tier = VIDEO_QUALITY_TIERS[Math.min(this.currentTier, this.getMaxTier())];
    const audioCap = Math.min(
      tier.audioMaxBitrate,
      CALL_QUALITY_MODE_INFO[this.qualityMode].opusMaxBps
    );
    await applyAudioSenderPriority(this.pc, audioCap);

    if (this.callMode === "video") {
      const shouldSendVideo = this.camEnabled && !this.videoPausedForAudio;
      await applyVideoSenderTier(this.pc, tier, shouldSendVideo);
    }
  }

  async start(): Promise<void> {
    this.stop();
    await this.applyCurrent();
    this.lastChangeAt = Date.now();
    this.timer = window.setInterval(() => {
      this.tick().catch(() => {});
    }, 2500);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  async setRelayState(isRelay: boolean): Promise<void> {
    if (this.isRelay === isRelay) return;
    this.isRelay = isRelay;
    const maxTier = this.getMaxTier();
    if (this.currentTier > maxTier) {
      this.currentTier = maxTier;
      this.lastChangeAt = Date.now();
      await this.applyCurrent();
    }
  }

  async setCameraEnabled(enabled: boolean): Promise<void> {
    this.camEnabled = enabled;
    if (!enabled) {
      // Stop pausing state when user intentionally turns camera off
      this.videoPausedForAudio = false;
    }
    await this.applyCurrent();
  }

  async setQualityMode(mode: CallQualityMode): Promise<void> {
    this.qualityMode = mode;
    const maxTier = this.getMaxTier();
    this.currentTier = Math.min(this.currentTier, maxTier);
    this.badStreak = 0;
    this.goodStreak = 0;
    this.lastChangeAt = Date.now();
    await this.applyCurrent();
    const t = VIDEO_QUALITY_TIERS[this.currentTier];
    this.onStatusChange?.({
      videoPausedForAudio: this.videoPausedForAudio,
      tierLabel: t.label,
    });
  }

  getSnapshot(): AdaptiveSnapshot {
    return { ...this.lastSnapshot };
  }

  private async tick(): Promise<void> {
    if (this.pc.signalingState === "closed" || this.pc.connectionState === "closed") {
      this.stop();
      return;
    }

    const now = Date.now();
    let stats: RTCStatsReport;
    try {
      stats = await this.pc.getStats();
    } catch {
      return;
    }

    let videoBytesSent = 0;
    let audioBytesSent = 0;
    let packetsSent = 0;
    let packetsLost = 0;
    let packetsRecv = 0;
    let framesDropped = 0;
    let fps: number | null = null;
    let qualityLimitationReason = "none";
    let availBps: number | null = null;
    let rttSec = 0;
    let jitterSec = 0;

    let selectedPairId = "";
    let activePair: any = null;
    const candidates = new Map<string, any>();

    stats.forEach((report: any) => {
      if (report.type === "transport" && report.selectedCandidatePairId) {
        selectedPairId = report.selectedCandidatePairId;
      } else if (report.type === "local-candidate" || report.type === "remote-candidate") {
        candidates.set(report.id, report);
      } else if (report.type === "outbound-rtp" && !report.isRemote) {
        const kind = report.kind || report.mediaType;
        if (kind === "video") {
          videoBytesSent += Number(report.bytesSent) || 0;
          packetsSent += Number(report.packetsSent) || 0;
          if (typeof report.framesPerSecond === "number") fps = report.framesPerSecond;
          if (report.qualityLimitationReason) {
            qualityLimitationReason = String(report.qualityLimitationReason);
          }
        } else if (kind === "audio") {
          audioBytesSent += Number(report.bytesSent) || 0;
          packetsSent += Number(report.packetsSent) || 0;
        }
      } else if (report.type === "remote-inbound-rtp") {
        packetsLost += Math.max(0, Number(report.packetsLost) || 0);
        if (typeof report.roundTripTime === "number" && report.roundTripTime > rttSec) {
          rttSec = report.roundTripTime;
        }
        if (typeof report.jitter === "number" && report.jitter > jitterSec) {
          jitterSec = report.jitter;
        }
      } else if (report.type === "inbound-rtp" && !report.isRemote) {
        const kind = report.kind || report.mediaType;
        packetsRecv += Math.max(0, Number(report.packetsReceived) || 0);
        packetsLost += Math.max(0, Number(report.packetsLost) || 0);
        if (kind === "video") {
          framesDropped += Math.max(0, Number(report.framesDropped) || 0);
        }
        if (typeof report.jitter === "number" && report.jitter > jitterSec) {
          jitterSec = report.jitter;
        }
      }
    });

    if (selectedPairId) activePair = stats.get(selectedPairId) || null;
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

    if (activePair) {
      if (typeof activePair.availableOutgoingBitrate === "number" && activePair.availableOutgoingBitrate > 0) {
        availBps = activePair.availableOutgoingBitrate;
      }
      if (typeof activePair.currentRoundTripTime === "number" && activePair.currentRoundTripTime > 0) {
        rttSec = Math.max(rttSec, activePair.currentRoundTripTime);
      }
      const local = candidates.get(activePair.localCandidateId);
      const remote = candidates.get(activePair.remoteCandidateId);
      const isRelayNow =
        String(local?.candidateType || "").toLowerCase() === "relay" ||
        String(remote?.candidateType || "").toLowerCase() === "relay";
      if (isRelayNow !== this.isRelay) {
        this.isRelay = isRelayNow;
      }
    }

    if (!this.prev) {
      this.prev = {
        ts: now,
        videoBytesSent,
        audioBytesSent,
        packetsSent,
        packetsLost,
        packetsRecv,
        framesDropped,
      };
      return;
    }

    const elapsedSec = Math.max(0.5, (now - this.prev.ts) / 1000);
    const actualVideoBitrateBps = Math.max(
      0,
      Math.round(((videoBytesSent - this.prev.videoBytesSent) * 8) / elapsedSec)
    );
    const actualAudioBitrateBps = Math.max(
      0,
      Math.round(((audioBytesSent - this.prev.audioBytesSent) * 8) / elapsedSec)
    );
    const deltaLost = Math.max(0, packetsLost - this.prev.packetsLost);
    const deltaTotal = Math.max(
      0,
      packetsSent - this.prev.packetsSent + (packetsRecv - this.prev.packetsRecv) + deltaLost
    );
    const rawLossPct = deltaTotal > 0 ? Math.min(100, (deltaLost / deltaTotal) * 100) : 0;
    const framesDroppedDelta = Math.max(0, framesDropped - this.prev.framesDropped);
    const rawRttMs = rttSec * 1000;
    const rawJitterMs = jitterSec * 1000;

    this.prev = {
      ts: now,
      videoBytesSent,
      audioBytesSent,
      packetsSent,
      packetsLost,
      packetsRecv,
      framesDropped,
    };

    // EWMA smoothing avoids jittery tier switches from single-interval spikes
    const alpha = 0.4;
    this.smoothedLoss = this.smoothedLoss * (1 - alpha) + rawLossPct * alpha;
    this.smoothedRtt = this.smoothedRtt > 0 ? this.smoothedRtt * (1 - alpha) + rawRttMs * alpha : rawRttMs;
    this.smoothedJitter =
      this.smoothedJitter > 0 ? this.smoothedJitter * (1 - alpha) + rawJitterMs * alpha : rawJitterMs;
    if (availBps !== null) {
      this.smoothedAvailBps =
        this.smoothedAvailBps !== null
          ? this.smoothedAvailBps * (1 - alpha) + availBps * alpha
          : availBps;
    }

    const sample: NetworkHealthSample = {
      availableOutgoingBitrateBps: this.smoothedAvailBps,
      packetLossPct: Number(this.smoothedLoss.toFixed(1)),
      rttMs: Math.round(this.smoothedRtt),
      jitterMs: Math.round(this.smoothedJitter),
      framesDroppedDelta,
      framesPerSecond: fps,
      qualityLimitationReason,
      actualVideoBitrateBps,
      actualAudioBitrateBps,
    };

    if (this.callMode === "video" && this.camEnabled) {
      const decision = evaluateAdaptiveQualityStep({
        currentTier: this.currentTier,
        minTier: 0,
        maxTier: this.getMaxTier(),
        isVideoPausedForAudio: this.videoPausedForAudio,
        sample,
        badStreak: this.badStreak,
        goodStreak: this.goodStreak,
        msSinceLastChange: now - this.lastChangeAt,
        allowVideoPause: true,
      });

      this.badStreak = decision.nextBadStreak;
      this.goodStreak = decision.nextGoodStreak;

      if (decision.reason !== "hold") {
        const prevPaused = this.videoPausedForAudio;
        const prevTier = this.currentTier;
        this.currentTier = decision.nextTier;
        this.videoPausedForAudio = decision.pauseVideoForAudio;
        this.lastChangeAt = now;
        await this.applyCurrent();

        if (prevPaused !== this.videoPausedForAudio || prevTier !== this.currentTier) {
          const tier = VIDEO_QUALITY_TIERS[this.currentTier];
          this.onStatusChange?.({
            videoPausedForAudio: this.videoPausedForAudio,
            tierLabel: tier.label,
          });
        }
      }
    }

    const t = VIDEO_QUALITY_TIERS[this.currentTier];
    this.lastSnapshot = {
      mode: this.qualityMode,
      tierId: t.id,
      tierLabel: t.label,
      targetFps: t.maxFramerate,
      maxBitrateBps: t.maxBitrate,
      actualVideoBitrateBps,
      actualAudioBitrateBps,
      availableOutgoingBitrateBps: this.smoothedAvailBps ? Math.round(this.smoothedAvailBps) : null,
      packetLossPct: sample.packetLossPct,
      rttMs: sample.rttMs,
      jitterMs: sample.jitterMs,
      framesDropped: framesDroppedDelta,
      qualityLimitationReason,
      videoPausedForAudio: this.videoPausedForAudio,
      isRelay: this.isRelay,
    };
  }
}
