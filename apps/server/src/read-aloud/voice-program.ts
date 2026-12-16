import { availableParallelism } from "node:os";
import { messageText } from "../dictation/message-text.ts";
import type { VoiceBackend, VoicePaths } from "./voice-backend.ts";
import type { VoiceRequest } from "./voice-engine.ts";

const [kind, scriptJson] = process.argv.slice(2);

function send(message: object): void {
  process.send?.(message, undefined, undefined, (error) => {
    if (error) process.exit(1);
  });
}

async function load(paths: VoicePaths): Promise<VoiceBackend> {
  if (kind === "real") {
    const threads = Math.max(1, Math.min(4, availableParallelism() - 1));
    return (await import("./kokoro.ts")).loadKokoro(paths, threads);
  }
  if (kind === "fake" && scriptJson !== undefined) {
    const { fakeVoice } = await import("./fake-voice.ts");
    return fakeVoice(JSON.parse(scriptJson) as object);
  }
  throw new Error("The voice program takes `real`, or `fake` and a script");
}

let backend: Promise<VoiceBackend> | undefined;
let queue = Promise.resolve();

async function answer(request: VoiceRequest): Promise<void> {
  try {
    if (request.op === "load") {
      backend = load(request.paths);
      await backend;
      send({ id: request.id, ok: true });
      return;
    }
    if (!backend) throw new Error("No voice is loaded");
    const pcm = await (await backend).speak(request.text, request.voice, request.speed);
    send({ id: request.id, ok: true, pcm });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    send({ id: request.id, ok: false, message: messageText(message, 300) });
  }
}

process.on("disconnect", () => process.exit(0));
process.on("message", (request: VoiceRequest) => {
  queue = queue.then(() => answer(request));
});
send({ ready: true });
