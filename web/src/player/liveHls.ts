/**
 * Live TV prefers a steady picture over sitting on the live edge.
 * hls.js otherwise starts in low-latency mode and a stall calls startLoad()
 * with no position, which seeks back to the edge and makes the picture jump.
 */
export const LIVE_HLS_CONFIG = {
  lowLatencyMode: false,
  /** Seconds behind the live edge. Inside the 5–10s range that keeps sports watchable. */
  liveSyncDuration: 8,
  /** How far behind the edge the playhead may sit before one resync. Large on purpose. */
  liveMaxLatencyDuration: 45,
  maxLiveSyncPlaybackRate: 1,
  liveDurationInfinity: true,
  liveSyncMode: "buffered" as const,
  /** Keep a bounded back buffer so a long game cannot grow the renderer without limit. */
  backBufferLength: 30,
  /** Honored by hls.js 1.5–1.7 for live even though the name is deprecated. */
  liveBackBufferLength: 30,
  maxBufferLength: 30,
  maxMaxBufferLength: 60,
  /** IPTV discontinuities are often wider than the 0.1s default hole. */
  maxBufferHole: 1,
  nudgeOffset: 0.2,
  nudgeMaxRetry: 6,
  fragLoadingMaxRetry: 6,
};

/** A stuck `waiting` event reloads the current playhead after this long. */
export const WAITING_RECOVER_MS = 8_000;

export const MEDIA_RECOVERY_LIMIT = 3;
export const MEDIA_RECOVERY_WINDOW_MS = 30_000;
export const NETWORK_RETRY_LIMIT = 6;

/** Position passed to startLoad after a stall. Never the hls.js "jump to live edge" value of -1. */
export function stallResumePosition(currentTime: number): number {
  if (!Number.isFinite(currentTime) || currentTime < 0) return 0;
  return currentTime;
}

export interface LiveRecoveryState {
  mediaAttempts: number[];
  networkAttempt: number;
}

export function initialLiveRecovery(): LiveRecoveryState {
  return { mediaAttempts: [], networkAttempt: 0 };
}

export type LiveErrorKind = "media" | "network" | "other";

export type LiveAction =
  | { kind: "recover-media"; position: number }
  | { kind: "retry-network"; position: number; delayMs: number }
  | { kind: "reload"; position: number }
  | { kind: "fail"; detail: string };

/** Backoff for a fatal network error. The first retry waits 0.5s and later ones cap at 8s. */
export function networkRetryDelayMs(attempt: number): number {
  const step = Math.max(0, attempt);
  return Math.min(8_000, 500 * 2 ** step);
}

export function onLiveFatal(
  state: LiveRecoveryState,
  errorType: LiveErrorKind,
  detail: string,
  position: number,
  now: number,
): { state: LiveRecoveryState; action: LiveAction } {
  if (errorType === "media") {
    const recent = state.mediaAttempts.filter((at) => now - at < MEDIA_RECOVERY_WINDOW_MS);
    if (recent.length >= MEDIA_RECOVERY_LIMIT) {
      return { state: { ...state, mediaAttempts: recent }, action: { kind: "fail", detail } };
    }
    return {
      state: { ...state, mediaAttempts: [...recent, now] },
      action: { kind: "recover-media", position },
    };
  }
  if (errorType === "network") {
    if (state.networkAttempt >= NETWORK_RETRY_LIMIT) {
      return { state, action: { kind: "fail", detail } };
    }
    const delayMs = networkRetryDelayMs(state.networkAttempt);
    return {
      state: { ...state, networkAttempt: state.networkAttempt + 1 },
      action: { kind: "retry-network", position, delayMs },
    };
  }
  return { state, action: { kind: "fail", detail } };
}

export function onWaitingElapsed(position: number): LiveAction {
  return { kind: "reload", position };
}

/** A resumed picture clears network backoff. Media retries stay inside the 30s window. */
export function onLivePlaying(state: LiveRecoveryState): LiveRecoveryState {
  return { ...state, networkAttempt: 0 };
}

export interface LiveHlsControls {
  startLoad(position: number): void;
  recoverMediaError(): void;
  config: { startPosition: number };
}

/** Applies one recovery action. Network retries are scheduled; they do not seek to the live edge. */
export function applyLiveAction(
  action: LiveAction,
  hls: LiveHlsControls,
  schedule: (delayMs: number, run: () => void) => void,
): void {
  if (action.kind === "recover-media") {
    hls.config.startPosition = action.position;
    hls.recoverMediaError();
    return;
  }
  if (action.kind === "retry-network") {
    schedule(action.delayMs, () => hls.startLoad(action.position));
    return;
  }
  if (action.kind === "reload") {
    hls.startLoad(action.position);
  }
}
