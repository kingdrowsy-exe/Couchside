export interface VisiblePoll {
  start: () => void;
  stop: () => void;
  onVisibilityChange: () => void;
}

/**
 * Runs `load` immediately and on an interval only while `isVisible` is true.
 * A hidden document does not schedule the next tick.
 */
export function createVisiblePoll(
  load: () => void,
  intervalMs: number,
  isVisible: () => boolean,
  schedule: (fn: () => void, ms: number) => number = (fn, ms) => setInterval(fn, ms) as unknown as number,
  cancel: (id: number) => void = (id) => clearInterval(id as unknown as ReturnType<typeof setInterval>),
): VisiblePoll {
  let timer: number | undefined;

  const clear = () => {
    if (timer === undefined) return;
    cancel(timer);
    timer = undefined;
  };

  const arm = (runNow: boolean) => {
    clear();
    if (!isVisible()) return;
    if (runNow) load();
    timer = schedule(() => {
      if (!isVisible()) {
        clear();
        return;
      }
      load();
    }, intervalMs);
  };

  return {
    start: () => arm(true),
    stop: clear,
    onVisibilityChange: () => arm(true),
  };
}
