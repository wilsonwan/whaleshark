import type { AdapterSession } from "../adapter.ts";

/**
 * The adapter session, with `release` run once its `close` is called, before the adapter closes,
 * and `closed`, when given, once the adapter's close has ended, however it ended. Every other
 * member is the adapter session's own.
 */
export function releasing(
  session: AdapterSession,
  release: () => void,
  closed?: () => void,
): AdapterSession {
  const close = async () => {
    release();
    try {
      await session.close();
    } finally {
      closed?.();
    }
  };
  return new Proxy(session, {
    get(target, key): unknown {
      if (key === "close") return close;
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      const method: unknown = value.bind(target);
      return method;
    },
  });
}
