import type { AdapterSession } from "../adapter.ts";

/**
 * The adapter session, with `release` run once its `close` is called, before the adapter closes.
 * Every other member is the adapter session's own, so members a later version adds pass through.
 */
export function releasing(session: AdapterSession, release: () => void): AdapterSession {
  const close = () => {
    release();
    return session.close();
  };
  return new Proxy(session, {
    get(target, key) {
      if (key === "close") return close;
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
