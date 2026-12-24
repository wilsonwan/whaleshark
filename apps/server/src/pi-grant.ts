import { statSync } from "node:fs";
import type { Duplex } from "node:stream";
import type { AdapterTools } from "./adapter.ts";
import { programBeside } from "./paths.ts";
import type { SessionClock } from "./timeline.ts";

export const piExtension = programBeside(import.meta.url, "pi-extension");

export function extensionExists(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function giveTools(
  pipe: Duplex,
  { url, token, servers, confirmServers }: AdapterTools,
  clock: SessionClock,
  clash?: (name: string) => void,
  only?: readonly string[],
) {
  return new Promise<boolean>((resolve) => {
    let reply = "";
    let settled = false;
    const offered = servers.map((server) => [server.name, server.url.slice(url.length + 3)]);
    const timer = clock.setTimeout(() => finish(false), 30000);
    function finish(success: boolean) {
      if (settled) return;
      settled = true;
      clock.clearTimeout(timer);
      if (success) {
        const names = servers.flatMap(({ name }, index) => {
          if (reply[index + 1] === "1") return [name];
          clash?.(name);
          return [];
        });
        confirmServers?.(names);
      } else confirmServers?.([]);
      resolve(success);
      pipe.destroy();
    }
    pipe.on("error", () => finish(false));
    pipe.on("data", (bytes: Buffer) => {
      if (reply.length + bytes.length > 1 + servers.length) return finish(false);
      reply += bytes.toString();
      if (!/^1[01]*$/.test(reply)) finish(false);
    });
    pipe.once("end", () => {
      if (pipe.writableFinished) finish(reply.length === 1 + servers.length);
      else pipe.once("finish", () => finish(reply.length === 1 + servers.length));
    });
    pipe.once("close", () => finish(false));
    pipe.end(
      JSON.stringify({
        url,
        token,
        ...(servers.length && { servers: offered }),
        ...(only && { only }),
      }),
    );
  });
}
