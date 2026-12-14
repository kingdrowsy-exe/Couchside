import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Channel, EpgListing, fetchEpg, streamUrlFor } from "../api.js";
import MediaPlayer from "../ui/MediaPlayer.js";
import { epgTime } from "../hooks/useEpg.js";
import { setMeasured } from "../utils/measuredQuality.js";
import GuideAlerts from "./GuideAlerts.js";
import { nowAndNext } from "./programs.js";
import ScoreBug from "./ScoreBug.js";
import "./player.css";

// One live-TV player for the whole app. It is rendered here, above the routes, so changing page never
// unmounts it and the stream keeps playing. On Live TV it is docked onto a placeholder in the page
// layout; everywhere else it shrinks to a floating mini player.

interface PlaybackCatchup {
  start: number;
  end: number;
  title: string;
}

interface PlayerContextValue {
  channel: Channel | null;
  catchup: PlaybackCatchup | null;
  resolution: string | null;
  theater: boolean;
  toggleTheater: () => void;
  play: (channel: Channel, catchup?: PlaybackCatchup) => void;
  stop: () => void;
  /** Live TV hands over the element the player should sit on. */
  slotRef: (el: HTMLElement | null) => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error("usePlayer must be used inside PlayerProvider");
  return ctx;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: string;
}

function sameBox(a: Box | null, b: Box | null): boolean {
  if (!a || !b) return a === b;
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height && a.radius === b.radius;
}

type HostValue = PlayerContextValue & { setResolution: (q: string) => void };

function PlayerHost({ slot, value }: { slot: HTMLElement | null; value: HostValue }) {
  const navigate = useNavigate();
  const regionRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const { channel, catchup, theater, toggleTheater, stop } = value;
  const docked = !!slot;
  const [programs, setPrograms] = useState<{ now: EpgListing | null; next: EpgListing | null }>({ now: null, next: null });

  useEffect(() => {
    if (!channel || catchup) {
      setPrograms({ now: null, next: null });
      return;
    }
    let cancelled = false;
    const load = () => {
      fetchEpg(channel.id)
        .then((res) => {
          if (!cancelled) setPrograms(nowAndNext(res.listings));
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [channel, catchup]);

  // While docked, keep the player on the placeholder: update on scroll, resize and every frame.
  useEffect(() => {
    if (!slot || !channel) {
      setBox(null);
      return;
    }
    const measure = () => {
      const region = regionRef.current;
      if (!region) return;
      const r = slot.getBoundingClientRect();
      const o = region.getBoundingClientRect();
      const next: Box = {
        left: Math.round(r.left - o.left),
        top: Math.round(r.top - o.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
        radius: getComputedStyle(slot).borderRadius,
      };
      setBox((prev) => (sameBox(prev, next) ? prev : next));
    };
    let frame = 0;
    const loop = () => {
      measure();
      frame = requestAnimationFrame(loop);
    };
    loop();
    // Scroll events from any scroller (the page stage scrolls, not the window) and layout changes.
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  }, [slot, channel]);

  if (!channel) return null;

  const style = docked
    ? box
      ? { left: box.left, top: box.top, width: box.width, height: box.height, borderRadius: box.radius }
      : { visibility: "hidden" as const }
    : undefined;

  return (
    <div className="phost" ref={regionRef}>
      <div className={`phost__box ${docked ? "is-docked" : "is-mini"}`} style={style}>
        <MediaPlayer
          src={
            catchup
              ? `/api/stream/live/${channel.id}/catchup?start=${catchup.start}&end=${catchup.end}`
              : streamUrlFor("live", channel.id)
          }
          isHls
          live={!catchup}
          fill
          compact={!docked}
          title={catchup?.title ?? programs.now?.title ?? channel.name}
          subtitle={channel.category}
          nowLine={
            programs.now
              ? `Now · ${programs.now.title}`
              : undefined
          }
          nextLine={
            programs.next
              ? `Next · ${programs.next.title} at ${new Date(epgTime(programs.next.start)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
              : undefined
          }
          theater={theater}
          onToggleTheater={docked ? toggleTheater : undefined}
          onClose={stop}
          onExpand={() => navigate("/live")}
          onQuality={(label) => {
            value.setResolution(label);
            setMeasured(channel.id, label);
          }}
        />
        {docked && !catchup && <ScoreBug channel={channel} />}
      </div>
    </div>
  );
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [channel, setChannel] = useState<Channel | null>(null);
  const [catchup, setCatchup] = useState<PlaybackCatchup | null>(null);
  const [resolution, setResolution] = useState<string | null>(null);
  const [theater, setTheater] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  const play = useCallback((c: Channel, nextCatchup?: PlaybackCatchup) => {
    setCatchup(nextCatchup ?? null);
    setChannel((prev) => {
      if (prev?.id !== c.id || !nextCatchup) setResolution(null);
      return c;
    });
  }, []);
  const stop = useCallback(() => {
    setChannel(null);
    setCatchup(null);
    setResolution(null);
  }, []);
  const toggleTheater = useCallback(() => setTheater((t) => !t), []);
  const slotRef = useCallback((el: HTMLElement | null) => setSlot(el), []);

  const value: HostValue = useMemo(
    () => ({ channel, catchup, resolution, theater, toggleTheater, play, stop, slotRef, setResolution }),
    [channel, catchup, resolution, theater, toggleTheater, play, stop, slotRef],
  );

  return (
    <PlayerContext.Provider value={value}>
      {children}
      <GuideAlerts />
      <PlayerHost slot={slot} value={value} />
    </PlayerContext.Provider>
  );
}
