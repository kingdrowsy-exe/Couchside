import { useEffect, useState, type MouseEvent } from "react";
import { Channel, EpgListing, createRecording, createReminder } from "../../api.js";
import { epgTime, formatClock, useChannelListings } from "../../hooks/useEpg.js";
import { canCatchUp, guideBox, guideSpan } from "../../player/programs.js";

interface GuideGridProps {
  channels: Channel[];
  onPlay: (channel: Channel) => void;
  onCatchup: (channel: Channel, listing: EpgListing) => void;
}

interface MenuState {
  x: number;
  y: number;
  channel: Channel;
  listing: EpgListing;
}

export default function GuideGrid({ channels, onPlay, onCatchup }: GuideGridProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const range = guideSpan(now);
  const span = range.end - range.start;
  const marker = ((now - range.start) / span) * 100;
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function remind(item: MenuState) {
    setMenu(null);
    try {
      await createReminder({
        channelId: item.channel.id,
        channelName: item.channel.name,
        title: item.listing.title,
        start: epgTime(item.listing.start),
        end: epgTime(item.listing.end),
      });
      setNote(`Reminder set for ${item.listing.title}`);
    } catch {
      setNote("Couldn't save that reminder");
    }
  }

  async function record(item: MenuState, series: boolean) {
    setMenu(null);
    try {
      const saved = await createRecording({
        channelId: item.channel.id,
        title: item.listing.title,
        start: epgTime(item.listing.start),
        end: epgTime(item.listing.end),
        series,
      });
      const count = saved.recordings.length;
      setNote(count ? `Recording ${count} airing${count === 1 ? "" : "s"} of ${item.listing.title}` : "That airing is already set");
    } catch {
      setNote("Couldn't schedule that recording");
    }
  }

  return (
    <div className="timeline" onClick={() => setMenu(null)}>
      <div className="timeline__scale">
        <span />
        <span className="timeline__hours">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i}>{new Date(range.start + i * 60 * 60 * 1000).toLocaleTimeString([], { hour: "numeric" })}</span>
          ))}
        </span>
      </div>
      {channels.map((channel) => (
        <GuideRow
          key={channel.id}
          channel={channel}
          window={range}
          now={now}
          marker={marker}
          onPlay={onPlay}
          onCatchup={onCatchup}
          onMenu={(event, listing) => {
            event.preventDefault();
            event.stopPropagation();
            setMenu({ x: event.clientX, y: event.clientY, channel, listing });
          }}
        />
      ))}
      {note && <p className="timeline__note">{note}</p>}
      {menu && (
        <div className="timeline__menu" style={{ left: menu.x, top: menu.y }} onClick={(event) => event.stopPropagation()}>
          <p>{menu.listing.title}</p>
          <button type="button" onClick={() => remind(menu)}>Remind me</button>
          <button type="button" onClick={() => record(menu, false)}>Record</button>
          <button type="button" onClick={() => record(menu, true)}>Record series</button>
        </div>
      )}
    </div>
  );
}

function GuideRow({
  channel,
  window,
  now,
  marker,
  onPlay,
  onCatchup,
  onMenu,
}: {
  channel: Channel;
  window: { start: number; end: number };
  now: number;
  marker: number;
  onPlay: (channel: Channel) => void;
  onCatchup: (channel: Channel, listing: EpgListing) => void;
  onMenu: (event: MouseEvent, listing: EpgListing) => void;
}) {
  const listings = useChannelListings(channel.id, true, "guide");
  return (
    <div className="timeline__row">
      <button type="button" className="timeline__name" onClick={() => onPlay(channel)}>
        {channel.name}
      </button>
      <div className="timeline__track">
        <i className="timeline__now" style={{ left: `${marker}%` }} />
        {listings.map((listing) => {
          const box = guideBox(listing, window);
          if (!box) return null;
          const start = epgTime(listing.start);
          const end = epgTime(listing.end);
          const live = start <= now && now < end;
          const past = canCatchUp(end, now, channel.archive, channel.archiveDays);
          return (
            <button
              key={listing.id}
              type="button"
              className={`timeline__prog ${live ? "is-live" : ""} ${past ? "is-past" : ""}`}
              style={{ left: `${box.left}%`, width: `${box.width}%` }}
              title={`${listing.title} · ${formatClock(listing.start)}`}
              onClick={() => {
                if (past) onCatchup(channel, listing);
                else if (live) onPlay(channel);
              }}
              onContextMenu={(event) => onMenu(event, listing)}
            >
              <span>{listing.title}</span>
              <small>{formatClock(listing.start)}</small>
            </button>
          );
        })}
      </div>
    </div>
  );
}
