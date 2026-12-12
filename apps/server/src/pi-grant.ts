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

export function giveTools(pipe: Duplex, { url, token }: AdapterTools, clock: SessionClock) {
  return new Promise<boolean>((resolve) => {
    let accepted = false;
    const timer = clock.setTimeout(() => finish(false), 30000);
    function finish(success: boolean) {
      clock.clearTimeout(timer);
      resolve(success);
      pipe.destroy();
    }
    pipe.on("error", () => finish(false));
    pipe.on("data", (bytes: Buffer) => {
      if (accepted || bytes.length !== 1 || bytes.toString() !== "1") finish(false);
      else accepted = true;
    });
    pipe.once("end", () => {
      if (pipe.writableFinished) finish(accepted);
      else pipe.once("finish", () => finish(accepted));
    });
    pipe.once("close", () => finish(false));
    pipe.end(JSON.stringify({ url, token }));
  });
}
