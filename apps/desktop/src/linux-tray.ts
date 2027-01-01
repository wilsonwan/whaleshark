import { setTimeout as pause } from "node:timers/promises";
import { runLimited } from "./ssh/run-limited";

const watcher = "org.kde.StatusNotifierWatcher";

async function bus(args: string[], signal: AbortSignal) {
  const reply = await runLimited(
    "/usr/bin/busctl",
    ["--user", "--no-pager", "--full", "--auto-start=no", ...args],
    {
      env: process.env,
      timeoutMs: 1500,
      maxBytes: 256 * 1024,
      stdout: "complete",
      signal,
    },
  );
  return reply.kind === "done" && reply.exitCode === 0 ? reply.output : "";
}

/** Checks for a registered host and, after the icon is created, this process's registered item. */
export function linuxTrayProbe(query = bus) {
  let owner: string | undefined;
  return async (icon: boolean, signal: AbortSignal) => {
    if (!icon) owner = undefined;
    for (const delay of [0, 100, 300, 600]) {
      if (delay) await pause(delay, undefined, { signal });
      const result = await query(
        [
          "get-property",
          watcher,
          "/StatusNotifierWatcher",
          watcher,
          "IsStatusNotifierHostRegistered",
          ...(icon ? ["RegisteredStatusNotifierItems"] : []),
        ],
        signal,
      );
      const [host, items] = result.trim().split("\n");
      if (host !== "b true") return false;
      if (!icon) return true;
      if (!items?.startsWith("as ")) return false;
      const services = new Set(
        Array.from(items.matchAll(/"([\w.:-]+)(?:@?\/[\w/]*)?"/g), (match) => match[1]),
      );
      if (owner) return services.has(owner);
      if (!services.size) continue;
      const names = await query(["--no-legend", "list"], signal);
      if (!names) return false;
      for (const line of names.split("\n")) {
        const [name, pid] = line.trim().split(/\s+/);
        if (name && pid === String(process.pid) && services.has(name)) {
          owner = name;
          return true;
        }
      }
    }
    return false;
  };
}
