/** One of a few values kept in this browser. Anything else that is stored reads as the first. */
export function storedChoice<Value extends string>(
  key: string,
  values: readonly [Value, ...Value[]],
) {
  const listeners = new Set<() => void>();
  let fallback = values[0];
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: (): Value => {
      try {
        const stored = localStorage.getItem(key);
        return values.find((value) => value === stored) ?? values[0];
      } catch {
        return fallback;
      }
    },
    set: (value: Value) => {
      try {
        localStorage.setItem(key, value);
      } catch {
        fallback = value;
      }
      for (const listener of listeners) listener();
    },
  };
}
