import type { Action, DesktopBrowser, Target } from "./desktop";

export const portOf = (address: URL) =>
  Number(address.port || (address.protocol === "https:" ? 443 : 80));

export async function forwardAddress(
  browser: DesktopBrowser,
  target: Target,
  connection: number,
  address: URL,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (signal.aborted) return;
  const remote = portOf(address);
  const create: Action = {
    action: "create",
    connection,
    remote,
    ...(address.hostname === "[::1]" && { family: 6 as const }),
    ...(address.hostname === "127.0.0.1" && { family: 4 as const }),
  };
  return new Promise((resolve) => {
    let id: number | undefined;
    let active = true;
    let checking = false;
    let changed = false;
    const off = browser.onChange(() => void check());
    const timeout = setTimeout(stop, 30_000);
    signal.addEventListener("abort", stop);
    function stop() {
      finish(undefined);
    }
    function finish(value: string | undefined) {
      if (!active) return;
      active = false;
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      off();
      resolve(value);
    }
    async function check() {
      if (checking) {
        changed = true;
        return;
      }
      checking = true;
      while (active) {
        changed = false;
        const snapshot = await browser.list(target);
        if (!active) return;
        if (snapshot?.connection !== connection) return stop();
        if (changed) continue;
        if (!id && snapshot.reason === "syncing") break;
        if (snapshot.reason) return stop();
        if (!id) {
          id = await browser.act(target, create);
          if (!id) return stop();
          continue;
        }
        const row = snapshot.rows.find((one) => one.id === id && one.remote === remote);
        if (row?.state === "starting") break;
        if (row?.state !== "open" || !row.local) return stop();
        const url = new URL(address);
        url.hostname = "127.0.0.1";
        url.port = String(row.local);
        return finish(url.href);
      }
      checking = false;
    }
    void check();
  });
}
