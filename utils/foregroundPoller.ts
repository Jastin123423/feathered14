// utils/foregroundPoller.ts
// Foreground-only adaptive polling engine & shared throttled presence heartbeat
// Zero polling occurs when document.visibilityState !== 'visible'.

export interface ForegroundPollerOptions {
  /** Minimum elapsed ms between two executions (protects against rapid tab-switching bursts) */
  minGapMs?: number;
  /** Run immediately when started (if tab is visible) */
  runImmediately?: boolean;
  /** Run immediately when tab transitions from hidden -> visible (if minGapMs elapsed) */
  runOnResume?: boolean;
}

/**
 * Creates a foreground-only adaptive poller.
 * - Automatically pauses all timers while the tab is hidden (`document.visibilityState !== 'visible'`).
 * - Dynamically queries `getIntervalMs()` before scheduling the next tick so intervals can adapt
 *   (e.g. 1.5s ringing -> 5s active chat -> 20s idle).
 * - Returns a cleanup function.
 */
export function createForegroundPoller(
  task: () => void | Promise<any>,
  getIntervalMs: () => number,
  options: ForegroundPollerOptions = {}
): () => void {
  const { minGapMs = 0, runImmediately = false, runOnResume = true } = options;

  let disposed = false;
  let timerId: number | null = null;
  let running = false;
  let lastRunAt = 0;

  const isVisible = () =>
    typeof document === 'undefined' || document.visibilityState === 'visible';

  const clearTimer = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const scheduleNext = () => {
    clearTimer();
    if (disposed || !isVisible()) return;
    const delay = Math.max(500, getIntervalMs());
    timerId = window.setTimeout(() => {
      void tick();
    }, delay);
  };

  const tick = async () => {
    if (disposed || !isVisible()) return;
    if (running) {
      scheduleNext();
      return;
    }

    const now = Date.now();
    if (minGapMs > 0 && lastRunAt > 0 && now - lastRunAt < minGapMs) {
      scheduleNext();
      return;
    }

    running = true;
    lastRunAt = now;
    try {
      await task();
    } catch {
      // Swallow polling errors so timer continues cleanly
    } finally {
      running = false;
      scheduleNext();
    }
  };

  const handleVisibilityChange = () => {
    if (disposed) return;
    if (!isVisible()) {
      clearTimer();
      return;
    }
    const elapsed = Date.now() - lastRunAt;
    if (runOnResume && (lastRunAt === 0 || elapsed >= Math.max(minGapMs, getIntervalMs()))) {
      void tick();
    } else {
      scheduleNext();
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  if (isVisible()) {
    if (runImmediately) {
      void tick();
    } else {
      scheduleNext();
    }
  }

  return () => {
    disposed = true;
    clearTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  };
}

/* ============================================================================
   SHARED PRESENCE HEARTBEAT (75s foreground-only + 60s global minimum guard)
   ============================================================================ */

export const PRESENCE_HEARTBEAT_INTERVAL_MS = 75_000;
export const PRESENCE_HEARTBEAT_MIN_GUARD_MS = 60_000;

let lastHeartbeatSentAt = 0;
let lastHeartbeatUserId = 0;

/**
 * Shared throttled presence heartbeat used across Layout.tsx and Chat.tsx.
 * Enforces a global 60-second minimum guard and skips completely when tab is hidden.
 */
export async function sendThrottledHeartbeat(
  userId: number | string | null | undefined,
  options?: { force?: boolean; token?: string | null }
): Promise<boolean> {
  const uid = Number(userId || 0);
  if (!uid) return false;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return false;
  }

  const now = Date.now();
  if (
    !options?.force &&
    lastHeartbeatUserId === uid &&
    now - lastHeartbeatSentAt < PRESENCE_HEARTBEAT_MIN_GUARD_MS
  ) {
    return false;
  }

  lastHeartbeatSentAt = now;
  lastHeartbeatUserId = uid;

  try {
    const token =
      options?.token ??
      (typeof localStorage !== 'undefined'
        ? localStorage.getItem('unera_token') || localStorage.getItem('token')
        : null);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-user-id': String(uid),
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    await fetch('/api/presence/heartbeat', {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: uid }),
    });
    return true;
  } catch {
    return false;
  }
}

export function resetHeartbeatGuard(): void {
  lastHeartbeatSentAt = 0;
  lastHeartbeatUserId = 0;
}
