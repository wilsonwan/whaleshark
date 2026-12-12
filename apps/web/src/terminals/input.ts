import { maxTerminalInputBytes } from "@whaleshark/protocol";
import type { Failure, Outcome } from "../sessions/project-actions";

const encoder = new TextEncoder();
const pasteLimit = 1024 * 1024;
export const tooMuchPaste = "That is too much to paste into a terminal (over 1 MiB)";
export const fitsPaste = (text: string) =>
  text.length <= pasteLimit && encoder.encode(text).length <= pasteLimit;

export function inputQueue(
  send: (text: string) => Promise<Outcome<unknown>>,
  report: (error: Failure) => void,
) {
  let pending = "";
  let bytes = 0;
  let busy = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function submit(chunk: string, retries = 0) {
    const reply = await send(chunk);
    if (stopped) return;
    if (!reply.ok) {
      const blocked = reply.failure.code === "terminal_busy";
      if (blocked && retries < 3) {
        timer = setTimeout(() => void submit(chunk, retries + 1), 100 * 2 ** retries);
        return;
      }
      pending = "";
      bytes = 0;
      report(blocked ? { message: "The terminal is not reading input" } : reply.failure);
    }
    busy = false;
    flush();
  }
  function flush() {
    if (!pending || busy || stopped) return;
    const buffer = new Uint8Array(Math.min(bytes, maxTerminalInputBytes));
    const { read, written } = encoder.encodeInto(pending, buffer);
    const chunk = pending.slice(0, read);
    pending = pending.slice(read);
    bytes -= written;
    busy = true;
    void submit(chunk);
  }
  return {
    push(text: string) {
      if (stopped || !text) return;
      const available = pasteLimit + 12 - bytes;
      const size = text.length > available ? Infinity : encoder.encode(text).length;
      if (size > available)
        return report({ message: "Too much input is waiting for the terminal." });
      if (/[\uD800-\uDFFF]/u.test(text))
        return report({ message: "The terminal cannot send incomplete text." });
      pending += text;
      bytes += size;
      flush();
    },
    stop() {
      stopped = true;
      pending = "";
      clearTimeout(timer);
    },
  };
}
