/** Calls the methods `latest` holds at the time of each call. */
export function forwarding<T extends object>(latest: { readonly current: T | null }): T {
  return new Proxy({} as T, {
    get:
      (_, key) =>
      (...args: unknown[]) =>
        (latest.current![key as keyof T] as (...args: unknown[]) => unknown)(...args),
  });
}
