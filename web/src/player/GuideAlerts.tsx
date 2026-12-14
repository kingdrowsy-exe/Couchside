import { useEffect, useState } from "react";
import { fetchGuide } from "../api.js";
import { createVisiblePoll } from "../utils/visiblePoll.js";

const seen = new Set<string>();

/** A banner when a reminder's program is about to start. Recording itself runs in the server. */
export default function GuideAlerts() {
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const poll = createVisiblePoll(
      () => {
        fetchGuide()
          .then(({ reminders }) => {
            const now = Date.now();
            const due = reminders.find((item) => !seen.has(item.id) && item.start - 60_000 <= now && now < item.start + 60_000);
            if (!due) return;
            seen.add(due.id);
            setMessage(`${due.title} is starting on ${due.channelName}`);
            window.setTimeout(() => setMessage((current) => (current?.includes(due.title) ? null : current)), 12_000);
          })
          .catch(() => {});
      },
      20_000,
      () => document.visibilityState === "visible",
    );
    poll.start();
    const onVisibility = () => poll.onVisibilityChange();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      poll.stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  if (!message) return null;
  return <div className="guide-alert">{message}</div>;
}
