import { setTimeout as sleep } from "node:timers/promises";
import { withTimeout } from "../apps/server/src/test-support.ts";

const waitMs = 60_000;

interface Reply {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message: string };
}

type Waiting = { resolve: (reply: Reply) => void; reject: (error: Error) => void };

/** A page of a Chromium that runs with `--remote-debugging-port`, driven from outside. */
export class Page {
  #socket: WebSocket;
  #last = 0;
  #waiting = new Map<number, Waiting>();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", ({ data }) => {
      const reply = JSON.parse(String(data)) as Reply;
      if (reply.id === undefined) return;
      this.#waiting.get(reply.id)?.resolve(reply);
      this.#waiting.delete(reply.id);
    });
    socket.addEventListener("close", () => {
      for (const { reject } of this.#waiting.values()) reject(new Error("The app closed its page"));
      this.#waiting.clear();
    });
  }

  /** Connects to the page whose address ends with `name`, once it is there. */
  static async open(port: number, name: string): Promise<Page> {
    const end = performance.now() + waitMs;
    for (;;) {
      const found = await fetch(`http://127.0.0.1:${port}/json/list`);
      const pages = (await found.json()) as { url: string; webSocketDebuggerUrl: string }[];
      const page = pages.find(({ url }) => new URL(url).pathname.endsWith(name));
      if (page) {
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise<void>((resolve, reject) => {
          socket.addEventListener("open", () => resolve(), { once: true });
          socket.addEventListener("error", () => reject(new Error("The page refused")), {
            once: true,
          });
        });
        return new Page(socket);
      }
      if (performance.now() > end) throw new Error(`The app shows no page ${name}`);
      await sleep(50);
    }
  }

  async send(method: string, params: object = {}): Promise<Record<string, unknown>> {
    const id = ++this.#last;
    const reply = new Promise<Reply>((resolve, reject) =>
      this.#waiting.set(id, { resolve, reject }),
    );
    this.#socket.send(JSON.stringify({ id, method, params }));
    const { result, error } = await withTimeout(reply, waitMs, method);
    if (error) throw new Error(`${method}: ${error.message}`);
    return result!;
  }

  /** Runs a function in the page, which sees nothing but its argument. */
  async run<A, T>(work: (argument: A) => T, argument: A): Promise<Awaited<T>> {
    const { result, exceptionDetails } = (await this.send("Runtime.evaluate", {
      expression: `(${String(work)})(${JSON.stringify(argument)})`,
      awaitPromise: true,
      returnByValue: true,
    })) as {
      result: { value: Awaited<T> };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  async press({ x, y }: { x: number; y: number }): Promise<void> {
    const at = { x, y, button: "left", clickCount: 1 };
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await Promise.all([
      this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at }),
      this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }),
    ]);
  }

  async type(letter: string): Promise<void> {
    const key = { key: letter, code: `Key${letter.toUpperCase()}` };
    const windowsVirtualKeyCode = letter.toUpperCase().charCodeAt(0);
    await Promise.all([
      this.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        ...key,
        text: letter,
        windowsVirtualKeyCode,
      }),
      this.send("Input.dispatchKeyEvent", { type: "keyUp", ...key, windowsVirtualKeyCode }),
    ]);
  }

  close(): void {
    this.#socket.close();
  }
}
