type Changed<T> = (value: T) => void;

/** Lets many follow what `start` follows for one. A later one gets the last value at once. */
export function shareWatch<T>(start: (changed: Changed<T>) => () => void) {
  const watchers = new Set<Changed<T>>();
  let last: { value: T } | undefined;
  let stop = () => {};
  return (changed: Changed<T>): (() => void) => {
    const watcher: Changed<T> = (value) => changed(value);
    watchers.add(watcher);
    if (watchers.size === 1)
      stop = start((value) => {
        last = { value };
        for (const each of watchers) each(value);
      });
    else if (last) watcher(last.value);
    return () => {
      if (!watchers.delete(watcher) || watchers.size) return;
      last = undefined;
      stop();
    };
  };
}
