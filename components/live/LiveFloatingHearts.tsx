// components/live/LiveFloatingHearts.tsx
// Isolated, GPU-composited floating reaction layer (max 18 simultaneous elements)
// so bursts never re-render the live video or chat stream.
import React, { memo } from "react";
import type { FloatingHeartItem } from "./types";

type Props = {
  hearts: FloatingHeartItem[];
};

export const LiveFloatingHearts: React.FC<Props> = memo(({ hearts }) => {
  if (!hearts.length) return null;

  return (
    <div
      className="pointer-events-none absolute right-2 bottom-[84px] w-[104px] h-[280px] overflow-visible z-20"
      aria-hidden="true"
    >
      {hearts.map((h) => (
        <span
          key={h.id}
          className="live-heart-float absolute bottom-0 right-4 select-none will-change-transform"
          style={
            {
              fontSize: `${h.size}px`,
              lineHeight: 1,
              ["--live-offset-x" as any]: `${h.offsetX}px`,
              ["--live-drift-x" as any]: `${h.driftX}px`,
              ["--live-rot" as any]: `${h.rotation}deg`,
              animationDuration: `${h.durationMs}ms`,
            } as React.CSSProperties
          }
        >
          {h.emoji}
        </span>
      ))}
    </div>
  );
});

LiveFloatingHearts.displayName = "LiveFloatingHearts";
