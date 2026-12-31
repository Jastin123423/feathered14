// components/CallScreen.tsx
import React, { useEffect, useMemo, useRef, useState } from "react";

type CallMode = "voice" | "video";
type CallPhase = "outgoing" | "incoming" | "connecting" | "reconnecting" | "active" | "ended";

export type CallScreenProps = {
  open: boolean;
  mode: CallMode;
  phase: CallPhase;
  peerName: string;
  peerAvatar?: string | null;
  localStream?: MediaStream | null;
  remoteStream?: MediaStream | null;
  micOn: boolean;
  camOn: boolean;
  speakerOn: boolean;
  mirrorLocal?: boolean;
  isFullScreen?: boolean;
  onToggleScreen?: () => void;
  onAccept?: () => void;
  onDecline?: () => void;
  onHangup: () => void;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleSpeaker: () => void;
  onFlipCamera?: () => void;
  topLabel?: string;
  subtitle?: string;
  errorText?: string | null;
  swapped?: boolean;
  onSwap?: () => void;
};

const AvatarCircle: React.FC<{ src?: string | null; name: string; size?: "lg" | "sm" }> = ({
  src,
  name,
  size = "lg",
}) => {
  const initials = useMemo(() => {
    const parts = (name || "U").trim().split(/\s+/).slice(0, 2);
    return parts.map((p) => p[0]?.toUpperCase()).join("").slice(0, 2) || "U";
  }, [name]);

  const dims = size === "lg" ? "w-[104px] h-[104px] text-3xl" : "w-14 h-14 text-lg";

  if (src) {
    return (
      <img
        src={src}
        alt={name}
        className={`${dims} rounded-full object-cover border-2 border-white/25 shadow-2xl`}
      />
    );
  }

  return (
    <div
      className={`${dims} rounded-full bg-[#1877F2]/25 border-2 border-white/25 flex items-center justify-center text-white font-bold shadow-2xl`}
    >
      {initials}
    </div>
  );
};

const IconBtn: React.FC<{
  icon: string;
  onClick: () => void;
  danger?: boolean;
  accept?: boolean;
  active?: boolean;
  muted?: boolean;
  label?: string;
  disabled?: boolean;
}> = ({ icon, onClick, danger, accept, active, muted, label, disabled }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    className={[
      "w-14 h-14 rounded-full flex items-center justify-center active:scale-95 transition-all shadow-lg disabled:opacity-50",
      danger
        ? "bg-[#ff3b30] hover:bg-[#e63329]"
        : accept
          ? "bg-[#22c55e] hover:bg-[#16a34a]"
          : muted
            ? "bg-white text-[#0b0f14] hover:bg-white/90"
            : active
              ? "bg-[#1877F2] text-white"
              : "bg-black/45 hover:bg-black/60 backdrop-blur-md text-white border border-white/15",
    ].join(" ")}
    aria-label={label || icon}
    title={label || icon}
  >
    <i className={`${icon} text-[20px]`} />
  </button>
);

export const CallScreen: React.FC<CallScreenProps> = ({
  open,
  mode,
  phase,
  peerName,
  peerAvatar,
  localStream,
  remoteStream,
  micOn,
  camOn,
  speakerOn,
  mirrorLocal = true,
  onAccept,
  onDecline,
  onHangup,
  onToggleMic,
  onToggleCam,
  onToggleSpeaker,
  onFlipCamera,
  topLabel = "End-to-end encrypted",
  subtitle,
  errorText,
  swapped = false,
  onSwap,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [audioBlocked, setAudioBlocked] = useState(false);

  const hasRemoteVideo = Boolean(
    remoteStream && remoteStream.getVideoTracks().some((t) => t.readyState === "live")
  );
  const hasLocalVideo = Boolean(
    localStream && localStream.getVideoTracks().some((t) => t.readyState === "live")
  );

  const showVideo = mode === "video";
  const isIncoming = phase === "incoming";
  const isActive = phase === "active";
  const isReconnecting = phase === "reconnecting";
  const isConnecting = phase === "connecting" || phase === "outgoing";
  const canSwap = showVideo && hasRemoteVideo && hasLocalVideo && typeof onSwap === "function";

  const fullIsLocal = swapped && showVideo && hasLocalVideo;
  const showFullVideo =
    showVideo && ((fullIsLocal && hasLocalVideo) || (!fullIsLocal && hasRemoteVideo && (isActive || isReconnecting)));
  const showSmallVideo = showVideo && (swapped ? hasRemoteVideo && (isActive || isReconnecting) : hasLocalVideo);

  // Re-attach streams whenever open, stream, swapped, or mounted video elements change.
  useEffect(() => {
    if (!open) return;
    const v = localVideoRef.current;
    if (v && localStream) {
      if (v.srcObject !== localStream) {
        v.srcObject = localStream;
      }
      v.muted = true;
      v.play?.().catch(() => {});
    }
  }, [open, localStream, swapped, showFullVideo, showSmallVideo, phase, camOn]);

  useEffect(() => {
    if (!open) return;
    const v = remoteVideoRef.current;
    if (v && remoteStream) {
      if (v.srcObject !== remoteStream) {
        v.srcObject = remoteStream;
      }
      // Video element stays muted because audio is routed exclusively through
      // <audio ref={remoteAudioRef}> — eliminates double-audio echo and ensures
      // video always autoplays on iOS/Safari/Chrome.
      v.muted = true;
      v.play?.().catch(() => {});
    }
  }, [open, remoteStream, swapped, showFullVideo, showSmallVideo, phase, hasRemoteVideo]);

  useEffect(() => {
    if (!open) return;
    const a = remoteAudioRef.current;
    if (a && remoteStream) {
      if (a.srcObject !== remoteStream) {
        a.srcObject = remoteStream;
      }
      a.muted = !speakerOn;
      a.volume = speakerOn ? 1 : 0;
      const p = a.play?.();
      if (p && typeof p.then === "function") {
        p.then(() => setAudioBlocked(false)).catch(() => setAudioBlocked(true));
      }
    }
  }, [open, remoteStream, speakerOn, phase]);

  // Reset controls visibility when call state changes
  useEffect(() => {
    if (!isActive || !showVideo || !hasRemoteVideo) {
      setControlsVisible(true);
    }
  }, [isActive, showVideo, hasRemoteVideo]);

  const handleUnlockAudio = () => {
    const a = remoteAudioRef.current;
    if (a) {
      a.muted = !speakerOn;
      a.volume = speakerOn ? 1 : 0;
      a.play?.()
        .then(() => setAudioBlocked(false))
        .catch(() => {});
    }
  };

  if (!open) return null;

  const sub =
    errorText ||
    subtitle ||
    (phase === "incoming"
      ? mode === "video"
        ? "Incoming video call…"
        : "Incoming voice call…"
      : phase === "outgoing"
        ? "Calling…"
        : phase === "connecting"
          ? "Connecting…"
          : phase === "reconnecting"
            ? "Reconnecting…"
            : "");

  const hideCenterOverlay = showVideo && isActive && hasRemoteVideo && !fullIsLocal;

  return (
    <div
      className="fixed inset-0 z-[9999] bg-[#0b0f14] overflow-hidden select-none"
      onClick={() => {
        if (audioBlocked) handleUnlockAudio();
        if (hideCenterOverlay) {
          setControlsVisible((v) => !v);
        }
      }}
    >
      <style>{`
        video::-webkit-media-controls,
        video::-webkit-media-controls-panel,
        video::-webkit-media-controls-play-button,
        video::-webkit-media-controls-start-playback-button {
          display: none !important;
          -webkit-appearance: none !important;
          opacity: 0 !important;
        }
      `}</style>

      {/* Dedicated remote audio output element (single source of audio, no echo) */}
      <audio ref={remoteAudioRef} autoPlay playsInline />

      {/* Background */}
      <div className="absolute inset-0 bg-gradient-to-b from-[#0f172a] via-[#111827] to-[#05070a]" />
      {peerAvatar && !showFullVideo && (
        <img
          src={peerAvatar}
          alt=""
          className="absolute inset-0 w-full h-full object-cover blur-3xl scale-125 opacity-25"
        />
      )}
      {!showFullVideo && <div className="absolute inset-0 bg-black/45" />}

      {/* Full-bleed video */}
      {showFullVideo && (
        <video
          key={fullIsLocal ? "full-local" : "full-remote"}
          ref={fullIsLocal ? localVideoRef : remoteVideoRef}
          autoPlay
          playsInline
          muted
          controls={false}
          disablePictureInPicture
          className={`absolute inset-0 w-full h-full object-cover ${
            fullIsLocal && mirrorLocal ? "-scale-x-100" : ""
          }`}
        />
      )}

      {/* Subtle top/bottom gradient scrims for control readability over video */}
      {showFullVideo && (
        <>
          <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/70 to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/80 to-transparent" />
        </>
      )}

      {/* Top Bar */}
      <div
        className={`absolute top-0 inset-x-0 pt-6 px-5 flex items-center justify-between transition-opacity duration-200 ${
          hideCenterOverlay && !controlsVisible ? "opacity-0 pointer-events-none" : "opacity-100"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {hideCenterOverlay && (
            <>
              <div className="min-w-0">
                <div className="text-white font-bold text-base truncate drop-shadow">
                  {peerName}
                </div>
                <div className="text-white/80 text-xs font-medium drop-shadow flex items-center gap-1.5">
                  <span
                    className={`inline-block w-2 h-2 rounded-full ${
                      isReconnecting ? "bg-amber-400 animate-pulse" : "bg-emerald-400"
                    }`}
                  />
                  <span>{sub || topLabel}</span>
                </div>
              </div>
            </>
          )}
        </div>

        {!hideCenterOverlay && (
          <div className="w-full text-center text-white/75 text-[12px] tracking-wide flex items-center justify-center gap-1.5">
            <i className="fas fa-lock text-[10px]" />
            <span>{topLabel}</span>
          </div>
        )}
      </div>

      {/* Tap-to-unmute helper if mobile browser blocks autoplay */}
      {audioBlocked && (isActive || isReconnecting) && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleUnlockAudio();
          }}
          className="absolute top-20 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-full bg-[#1877F2] text-white text-xs font-semibold shadow-xl flex items-center gap-2"
        >
          <i className="fas fa-volume-up" />
          <span>Tap to enable call audio</span>
        </button>
      )}

      {/* Center peer identity (voice calls or before remote video connects) */}
      {!hideCenterOverlay && (
        <div className="absolute top-[115px] left-0 right-0 flex flex-col items-center px-5 pointer-events-none">
          <div className="relative">
            {(isIncoming || isConnecting || isReconnecting) && (
              <div className="absolute -inset-3 rounded-full border-2 border-[#1877F2]/50 animate-ping" />
            )}
            <AvatarCircle src={peerAvatar} name={peerName} />
          </div>

          <div className="mt-5 text-white text-[30px] sm:text-[34px] font-extrabold text-center leading-tight drop-shadow-lg max-w-[90vw] truncate">
            {peerName}
          </div>

          {!!sub && (
            <div
              className={`mt-2 text-[17px] font-medium drop-shadow flex items-center gap-2 ${
                errorText ? "text-amber-300" : isReconnecting ? "text-amber-200" : "text-white/85"
              }`}
            >
              {(isConnecting || isReconnecting) && (
                <span className="inline-block w-2 h-2 rounded-full bg-[#38BDF8] animate-pulse" />
              )}
              <span>{sub}</span>
            </div>
          )}

          {showVideo && isActive && !hasRemoteVideo && (
            <div className="mt-2 text-white/60 text-xs">
              Waiting for peer video…
            </div>
          )}
        </div>
      )}

      {/* Floating PiP preview */}
      {showSmallVideo && (
        <div
          className="absolute top-20 right-4 z-20 w-[108px] h-[160px] rounded-2xl overflow-hidden border border-white/20 bg-black/60 shadow-2xl cursor-pointer active:scale-95 transition-transform"
          onClick={(e) => {
            e.stopPropagation();
            if (canSwap) onSwap?.();
          }}
          title={canSwap ? "Tap to swap view" : undefined}
        >
          <video
            key={swapped ? "pip-remote" : "pip-local"}
            ref={swapped ? remoteVideoRef : localVideoRef}
            autoPlay
            playsInline
            muted
            controls={false}
            disablePictureInPicture
            className={`w-full h-full object-cover ${
              !swapped && mirrorLocal ? "-scale-x-100" : ""
            }`}
          />
          {!swapped && !camOn && (
            <div className="absolute inset-0 bg-[#0f172a]/90 flex items-center justify-center">
              <i className="fas fa-video-slash text-white/70 text-lg" />
            </div>
          )}
        </div>
      )}

      {/* Bottom Controls */}
      <div
        className={`absolute bottom-0 inset-x-0 pb-10 pt-4 px-6 transition-opacity duration-200 ${
          hideCenterOverlay && !controlsVisible ? "opacity-0 pointer-events-none" : "opacity-100"
        }`}
        style={{ paddingBottom: "max(env(safe-area-inset-bottom), 36px)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {isIncoming ? (
          <div className="flex items-center justify-between max-w-[320px] mx-auto">
            <div className="flex flex-col items-center gap-2">
              <IconBtn
                icon="fas fa-phone-slash"
                onClick={onDecline || onHangup}
                danger
                label="Decline"
              />
              <span className="text-white/75 text-xs font-medium">Decline</span>
            </div>
            <div className="flex flex-col items-center gap-2">
              <IconBtn
                icon={showVideo ? "fas fa-video" : "fas fa-phone"}
                onClick={onAccept || (() => {})}
                accept
                label="Accept"
              />
              <span className="text-white/75 text-xs font-medium">Accept</span>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-4 sm:gap-5 max-w-[430px] mx-auto">
            {showVideo && (
              <>
                <IconBtn
                  icon={camOn ? "fas fa-video" : "fas fa-video-slash"}
                  onClick={onToggleCam}
                  muted={!camOn}
                  label={camOn ? "Turn off camera" : "Turn on camera"}
                />
                {onFlipCamera && (
                  <IconBtn
                    icon="fas fa-sync-alt"
                    onClick={onFlipCamera}
                    label="Flip camera"
                  />
                )}
              </>
            )}

            <IconBtn
              icon={speakerOn ? "fas fa-volume-up" : "fas fa-volume-mute"}
              onClick={onToggleSpeaker}
              muted={!speakerOn}
              label={speakerOn ? "Mute speaker" : "Unmute speaker"}
            />

            <IconBtn
              icon={micOn ? "fas fa-microphone" : "fas fa-microphone-slash"}
              onClick={onToggleMic}
              muted={!micOn}
              label={micOn ? "Mute mic" : "Unmute mic"}
            />

            <IconBtn
              icon="fas fa-phone-slash"
              onClick={onHangup}
              danger
              label="End call"
            />
          </div>
        )}

        {(isConnecting || isReconnecting) && (
          <div className="mt-5 text-center text-white/65 text-[12px]">
            {isReconnecting
              ? "Restoring your direct connection…"
              : "Establishing secure peer-to-peer connection…"}
          </div>
        )}
      </div>
    </div>
  );
};
