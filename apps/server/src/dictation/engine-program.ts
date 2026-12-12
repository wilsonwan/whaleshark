import type { EngineBackend } from "./engine-backend.ts";
import { maxErrorLength, type EngineRequest } from "./engine-messages.ts";
import type { FakeScript } from "./fake-backend.ts";
import { messageText } from "./message-text.ts";

/*
  The speech engine's program, started by `ChildEngine`. Its arguments are `real`, or `fake` and
  the script as JSON. It sends one `ready` message once its backend is set up and one reply to
  each request but `close`, and it exits on `close` or when its channel to the server closes.
*/

const [kind, scriptJson] = process.argv.slice(2);

function send(message: object): void {
  process.send?.(message, undefined, undefined, (error) => {
    if (error) process.exit(1);
  });
}

async function createBackend(): Promise<EngineBackend> {
  if (kind === "real") return (await import("./real-backend.ts")).createRealBackend();
  if (kind === "fake" && scriptJson !== undefined) {
    const { createFakeBackend } = await import("./fake-backend.ts");
    return createFakeBackend(JSON.parse(scriptJson) as FakeScript);
  }
  throw new Error("The engine program takes `real`, or `fake` and a script");
}

async function run(backend: EngineBackend, request: EngineRequest): Promise<unknown> {
  switch (request.op) {
    case "load":
      return backend.load(request.model, request.device);
    case "loadVoiceDetection":
      return backend.loadVoiceDetection(request.path);
    case "detectVoice":
      return backend.detectVoice(request.pcm);
    case "resetVoice":
      return backend.resetVoice();
    case "transcribe":
      return backend.transcribe(request.pcm, request.wordList);
    case "startPreview":
      return backend.startPreview();
    case "feedPreview":
      return backend.feedPreview(request.pcm);
    case "endPreview":
      return backend.endPreview();
    case "close":
      throw new Error("close has no reply");
  }
}

async function answer(request: EngineRequest, backend: EngineBackend): Promise<void> {
  try {
    const result = await run(backend, request);
    send({ type: "reply", id: request.id, ok: true, op: request.op, result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    send({
      type: "reply",
      id: request.id,
      ok: false,
      message: messageText(message, maxErrorLength),
    });
  }
}

async function main(): Promise<void> {
  process.on("disconnect", () => process.exit(0));
  const starting = createBackend();
  let started: EngineBackend | undefined;
  let busy = false;
  process.on("message", (request: EngineRequest) => {
    if (request.op === "close") {
      if (!started || busy) process.exit(0);
      else void started.close().finally(() => process.exit(0));
      return;
    }
    busy = true;
    void starting.then((backend) => answer(request, backend)).finally(() => (busy = false));
  });
  started = await starting;
  send({ type: "ready", system: started.system });
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
