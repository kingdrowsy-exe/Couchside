import { RefObject, useEffect, useState } from "react";
import Hls from "hls.js";
import {
  LIVE_HLS_CONFIG,
  WAITING_RECOVER_MS,
  applyLiveAction,
  initialLiveRecovery,
  onLiveFatal,
  onLivePlaying,
  onWaitingElapsed,
  stallResumePosition,
  type LiveErrorKind,
} from "../player/liveHls.js";

function liveErrorKind(type: string): LiveErrorKind {
  if (type === Hls.ErrorTypes.MEDIA_ERROR) return "media";
  if (type === Hls.ErrorTypes.NETWORK_ERROR) return "network";
  return "other";
}

export function useHlsVideo(
  videoRef: RefObject<HTMLVideoElement | null>,
  src: string | undefined,
  isHls: boolean,
  live = false,
) {
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    setError(null);
    setPlaying(false);

    let hls: Hls | null = null;
    let recovery = initialLiveRecovery();
    let recoveryAttempted = false;
    let pictureStarted = false;
    let networkTimer: number | undefined;
    let waitingTimer: number | undefined;

    const clearNetworkTimer = () => {
      if (networkTimer !== undefined) window.clearTimeout(networkTimer);
      networkTimer = undefined;
    };
    const clearWaiting = () => {
      if (waitingTimer !== undefined) window.clearTimeout(waitingTimer);
      waitingTimer = undefined;
    };
    const armWaiting = () => {
      clearWaiting();
      // The first `waiting` is just the picture starting. Reloading it aborts the
      // segment that is already on the way and the spinner never clears.
      if (!live || !hls || !pictureStarted) return;
      waitingTimer = window.setTimeout(() => {
        waitingTimer = undefined;
        if (!hls) return;
        const action = onWaitingElapsed(stallResumePosition(video.currentTime));
        applyLiveAction(action, hls, () => {});
        armWaiting();
      }, WAITING_RECOVER_MS);
    };

    const fail = (detail: string) => {
      setError(
        `Stream failed to load (${detail}). The provider may be unreachable or blocking this connection.`,
      );
    };

    const onPlaying = () => {
      pictureStarted = true;
      setPlaying(true);
      clearWaiting();
      recovery = onLivePlaying(recovery);
    };
    const onVideoError = () => {
      const mediaError = video.error;
      setError(mediaError ? `Playback error (code ${mediaError.code})` : "Playback error");
    };
    const onWaiting = () => armWaiting();
    const onCanPlay = () => clearWaiting();

    video.addEventListener("playing", onPlaying);
    video.addEventListener("error", onVideoError);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("canplay", onCanPlay);

    if (isHls && Hls.isSupported()) {
      if (live) video.playbackRate = 1;
      hls = new Hls(live ? LIVE_HLS_CONFIG : undefined);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (live && hls) {
          const position = stallResumePosition(video.currentTime);
          const step = onLiveFatal(recovery, liveErrorKind(data.type), data.details, position, Date.now());
          recovery = step.state;
          if (step.action.kind === "fail") {
            fail(step.action.detail);
            return;
          }
          applyLiveAction(step.action, hls, (delayMs, run) => {
            clearNetworkTimer();
            networkTimer = window.setTimeout(run, delayMs);
          });
          return;
        }
        switch (data.type) {
          case Hls.ErrorTypes.NETWORK_ERROR:
            if (!recoveryAttempted) {
              recoveryAttempted = true;
              hls?.startLoad();
            } else {
              fail(data.details);
            }
            break;
          case Hls.ErrorTypes.MEDIA_ERROR:
            if (!recoveryAttempted) {
              recoveryAttempted = true;
              hls?.recoverMediaError();
            } else {
              setError(`Playback error (${data.details})`);
            }
            break;
          default:
            fail(data.details);
        }
      });
      hls.loadSource(src);
      hls.attachMedia(video);
    } else {
      video.src = src;
    }

    video.play().catch(() => {
      // autoplay might be blocked; user can press play manually
    });

    return () => {
      clearNetworkTimer();
      clearWaiting();
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("error", onVideoError);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("canplay", onCanPlay);
      hls?.destroy();
    };
  }, [videoRef, src, isHls, live]);

  return { error, playing };
}
