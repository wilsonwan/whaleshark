import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { endedText, openedText, Page } from "./page.ts";

const body = /<body>([\s\S]*)<\/body>/.exec(
  readFileSync(join(import.meta.dirname, "index.html"), "utf8"),
)?.[1];
const id = "AAAAAAAAAAAAAAAA";
const text = () => document.body.innerText ?? document.body.textContent;
const shown = (name: string) => document.getElementById(name) as HTMLElement;

type Reply = { status: number; body?: string | ReadableStream<Uint8Array> };
let replies: Record<string, Reply[]>;
let asked: { path: string; body: Record<string, unknown> }[];

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = body ?? "";
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  replies = {};
  asked = [];
  vi.stubGlobal("fetch", async (path: string, init: { body: string }) => {
    asked.push({ path, body: JSON.parse(init.body) as Record<string, unknown> });
    const reply = replies[path]?.shift();
    if (!reply) throw new TypeError("Failed to fetch");
    return new Response(reply.body ?? "{}", { status: reply.status });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const start = (more: object = {}) => ({
  kind: "start",
  copy: "one",
  rev: 2,
  title: "Fly the kite",
  until: Date.now() + 3_600_000,
  suggest: false,
  fresh: true,
  older: false,
  away: false,
  items: [
    { n: 1, rev: 1, kind: "person", text: "Fly it", state: "done" },
    { n: 2, rev: 2, kind: "answer", text: "**Done**", state: "done" },
  ],
  ...more,
});

function stream() {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>({ start: (given) => void (controller = given) });
  return {
    readable,
    say: async (line: object) => {
      controller.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
      await vi.advanceTimersByTimeAsync(10);
    },
    end: async () => {
      controller.close();
      await vi.advanceTimersByTimeAsync(10);
    },
  };
}

test("it hands its secret in once and shows the session with its quiet line", async () => {
  const live = stream();
  replies = {
    open: [{ status: 200 }],
    watch: [{ status: 200, body: live.readable }],
  };
  void new Page(`#${id}.secret`).run();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start());
  expect(asked.map(({ path }) => path)).toEqual(["open", "watch"]);
  expect(asked[0]?.body).toEqual({ id, secret: "secret" });
  expect(JSON.stringify(asked[1]?.body)).not.toContain("secret");
  expect(shown("title").textContent).toBe("Fly the kite");
  expect(shown("items").innerHTML).toContain("<strong>Done</strong>");
  expect(shown("quiet").hidden).toBe(false);
  expect(shown("quiet").textContent).toBe("You are watching. You cannot change anything.");
  expect(shown("until").textContent).toMatch(/^This link works until .+\.$/);
  expect(shown("suggest").hidden).toBe(true);
  await live.say({
    kind: "items",
    rev: 3,
    items: [{ n: 2, rev: 3, kind: "answer", text: "Landed", state: "done" }],
  });
  expect(shown("items").children).toHaveLength(2);
  expect(shown("items").textContent).toBe("Fly itLanded");
});

test("it says that nothing is live while the computer of the session is away", async () => {
  const live = stream();
  replies = { watch: [{ status: 200, body: live.readable }] };
  void new Page(`#${id}`).run();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start({ away: true, title: "", items: [] }));
  expect(shown("away").hidden).toBe(false);
  expect(shown("away").textContent).toBe("This is not live now. It goes on by itself.");
  expect(shown("message").hidden).toBe(true);
  await live.say(start({ away: true }));
  await live.say({ kind: "away", away: false });
  expect(shown("away").hidden).toBe(true);
  await live.say({ kind: "away", away: true });
  expect(shown("away").hidden).toBe(false);
  expect(shown("items").textContent).toContain("Fly it");
  await live.say({ kind: "ended" });
  expect(shown("away").hidden).toBe(true);
});

test("nothing of the session is left on the page once the link ended", async () => {
  const live = stream();
  replies = { watch: [{ status: 200, body: live.readable }] };
  void new Page(`#${id}`).run();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start({ suggest: true }));
  expect(text()).toContain("Fly it");
  await live.say({ kind: "ended" });
  expect(shown("message").textContent).toBe(endedText);
  expect(endedText).toBe("This link has ended.");
  expect(document.body.innerHTML).not.toMatch(/Fly it|Done|Fly the kite/);
  expect(document.title).toBe("Whaleshark");
  expect(shown("quiet").hidden).toBe(true);
  expect(shown("suggest").hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(asked).toHaveLength(1);
});

test("it ends by itself when the time of the link is over", async () => {
  const page = new Page(`#${id}`);
  page.take(start({ until: Date.now() + 5000 }) as never);
  await vi.advanceTimersByTimeAsync(5001);
  expect(shown("message").textContent).toBe(endedText);
  expect(shown("items").children).toHaveLength(0);
});

test("a second browser reads that the link was opened already", async () => {
  replies = { open: [{ status: 409 }] };
  await new Page(`#${id}.secret`).run();
  expect(shown("message").textContent).toBe(openedText);
  expect(openedText).toBe("This link was opened in another browser already. Ask for a new one.");
});

test("a wrong link reads as one that ended", async () => {
  replies = { open: [{ status: 404 }], watch: [{ status: 404 }] };
  await new Page(`#${id}.wrong`).run();
  expect(shown("message").textContent).toBe(endedText);
  await new Page("").run();
  expect(shown("message").textContent).toBe(endedText);
});

test("without a connection it asks again from where it was, and forgets what it showed in a minute", async () => {
  const live = stream();
  replies = { watch: [{ status: 200, body: live.readable }] };
  void new Page(`#${id}`).run();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start());
  await live.end();
  await vi.advanceTimersByTimeAsync(1500);
  expect(asked[1]?.body).toEqual({ id, copy: "one", rev: 2 });
  expect(shown("items").children).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(shown("items").children).toHaveLength(0);
  expect(shown("title").textContent).toBe("");
});

test("earlier items are put before the others", async () => {
  const page = new Page(`#${id}`);
  page.take(
    start({
      older: true,
      items: [{ n: 5, rev: 5, kind: "step", text: "e", state: "done" }],
    }) as never,
  );
  expect(shown("older").hidden).toBe(false);
  replies.older = [
    {
      status: 200,
      body: JSON.stringify({
        older: false,
        items: [3, 4].map((n) => ({ n, rev: n, kind: "step", text: `${n}`, state: "done" })),
      }),
    },
  ];
  shown("older").click();
  await vi.advanceTimersByTimeAsync(10);
  expect(asked[0]?.body).toEqual({ id, before: 5 });
  expect(shown("items").textContent).toBe("34e");
  expect(shown("older").hidden).toBe(true);
});

test("a suggestion is sent only where the link has it, and says what became of it", async () => {
  const page = new Page(`#${id}`);
  page.take(start({ suggest: true }) as never);
  expect(shown("suggest").hidden).toBe(false);
  const words = shown("suggestion") as HTMLTextAreaElement;
  words.value = "Turn left";
  replies.suggest = [
    { status: 200, body: '{"say":"taken"}' },
    { status: 409, body: '{"say":"waiting"}' },
  ];
  shown("suggest").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(10);
  expect(asked[0]?.body).toEqual({ id, text: "Turn left" });
  expect(words.value).toBe("");
  expect(shown("answer").textContent).toBe("The owner will see it.");
  words.value = "Turn right";
  shown("suggest").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(10);
  expect(words.value).toBe("Turn right");
  expect(shown("answer").textContent).toBe("Your last suggestion still waits for the owner.");
});
