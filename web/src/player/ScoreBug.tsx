import { useEffect, useRef, useState } from "react";
import { Channel, LeagueId, SportsGame, fetchScoreboard } from "../api.js";
import { buildGameChannelIndex } from "../utils/gameChannels.js";
import { scoreEvent, type ScoreSnap } from "./programs.js";

const LEAGUES: LeagueId[] = ["nfl", "ncaaf", "mlb", "nhl"];
const LEAGUE_LABEL: Record<LeagueId, string> = { nfl: "NFL", ncaaf: "NCAA", mlb: "MLB", nhl: "NHL" };

function matchGame(channel: Channel, games: SportsGame[]): SportsGame | null {
  const index = buildGameChannelIndex([channel]);
  return games.find((game) => game.state === "in" && index.find(game).some((hit) => hit.id === channel.id)) ?? null;
}

/** Score and period on the picture, plus a card when a side's score goes up. */
export default function ScoreBug({ channel }: { channel: Channel }) {
  const [game, setGame] = useState<SportsGame | null>(null);
  const [card, setCard] = useState<string | null>(null);
  const snap = useRef<ScoreSnap | null>(null);
  const cardTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      Promise.all(LEAGUES.map((league) => fetchScoreboard(league).catch(() => null))).then((boards) => {
        if (cancelled) return;
        const games = boards.flatMap((board) => board?.games ?? []);
        const next = matchGame(channel, games);
        setGame(next);
        if (!next) {
          snap.current = null;
          return;
        }
        const event = scoreEvent(snap.current, next);
        if (!event) return;
        snap.current = event.snap;
        if (!event.card) return;
        setCard(event.card);
        if (cardTimer.current) window.clearTimeout(cardTimer.current);
        cardTimer.current = window.setTimeout(() => setCard(null), 8000);
      });
    };
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (cardTimer.current) window.clearTimeout(cardTimer.current);
    };
  }, [channel]);

  if (!game) return null;
  return (
    <div className="scorebug">
      <div className="scorebug__chip">
        <span className="tag tag--live">{LEAGUE_LABEL[game.league]}</span>
        <span className="nums">{game.away.abbr} {game.away.score ?? 0}</span>
        <span className="nums">{game.home.abbr} {game.home.score ?? 0}</span>
        {game.detail && <span className="muted">{game.detail}</span>}
      </div>
      {card && <div className="scorebug__card">{card}</div>}
    </div>
  );
}
