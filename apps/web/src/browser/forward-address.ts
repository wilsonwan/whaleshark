import type { DesktopBrowser, Target } from "./desktop";

export const portOf = (address: URL) =>
  Number(address.port || (address.protocol === "https:" ? 443 : 80));

export async function forwardAddress(
  browser: DesktopBrowser,
  target: Target,
  connection: number,
  address: URL,
  signal: AbortSignal,
): Promise<string | undefined> {
  const remote = portOf(address);
  const id = await browser.act(target, {
    action: "create",
    connection,
    remote,
    ...(address.hostname === "[::1]" && { family: 6 as const }),
    ...(address.hostname === "127.0.0.1" && { family: 4 as const }),
  });
  if (!id || signal.aborted) return;
  return new Promise((resolve) => {
    const off = browser.onChange(() => void check());
    const timeout = setTimeout(stop, 30_000);
    signal.addEventListener("abort", stop);
    function stop() {
      finish(undefined);
    }
    function finish(value: string | undefined) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      off();
      resolve(value);
    }
    async function check() {
      const snapshot = await browser.list(target);
      const row = snapshot?.rows.find((one) => one.id === id && one.remote === remote);
      if (snapshot?.connection !== connection || snapshot.reason || !row) return stop();
      if (row.state === "starting") return;
      if (row.state !== "open" || !row.local) return stop();
      const url = new URL(address);
      url.hostname = "127.0.0.1";
      url.port = String(row.local);
      finish(url.href);
    }
    void check();
  });
}
