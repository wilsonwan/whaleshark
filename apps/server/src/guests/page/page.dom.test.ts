import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { endedText, invitedText, openedText, Page, partText } from "./page.ts";

const body = /<body>([\s\S]*)<\/body>/.exec(
  readFileSync(join(import.meta.dirname, "index.html"), "utf8"),
)?.[1];
const id = "AAAAAAAAAAAAAAAA";
const text = () => document.body.innerText ?? document.body.textContent;
const shown = (name: string) => document.getElementById(name) as HTMLElement;

type Reply = { status: number; delay?: number; body?: string | ReadableStream<Uint8Array> };
let replies: Record<string, Reply[]>;
let asked: { path: string; body: Record<string, unknown> }[];

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  history.replaceState(null, "", `#${id}.secret`);
  document.body.innerHTML = body ?? "";
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  replies = {};
  asked = [];
  vi.stubGlobal(
    "fetch",
    async (path: string, init: { body: string; signal: AbortSignal | null }) => {
      asked.push({ path, body: JSON.parse(init.body) as Record<string, unknown> });
      const reply = replies[path]?.shift();
      if (!reply) throw new TypeError("Failed to fetch");
      if (reply.delay) await new Promise((resolve) => setTimeout(resolve, reply.delay));
      if (reply.body instanceof ReadableStream) {
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
        reply.body.pipeTo(writable, init.signal ? { signal: init.signal } : {}).catch(() => {});
        return new Response(readable, { status: reply.status });
      }
      return new Response(reply.body ?? "{}", { status: reply.status });
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const key = "K".repeat(43);
const name = `guest-${id}`;
const hour = 3_600_000;
const keep = (kept: string, until = Date.now() + hour, at = name) =>
  localStorage.setItem(at, JSON.stringify({ key: kept, until }));
const keptNow = () =>
  JSON.parse(localStorage.getItem(name) ?? "{}") as { key?: string; until?: number };
/** The page of a browser that opened the link before. */
function back(): Page {
  keep(key);
  return new Page(`#${id}`);
}

const start = (more: object = {}) => ({
  kind: "start",
  copy: "one",
  rev: 2,
  title: "Fly the kite",
  until: Date.now() + hour,
  left: hour,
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

test("it waits for a press, hands its secret in once and shows the session with its quiet line", async () => {
  const live = stream();
  replies = {
    open: [{ status: 200 }],
    watch: [{ status: 200, body: live.readable }],
  };
  await new Page(`#${id}.secret`).begin();
  expect(shown("message").textContent).toBe(invitedText);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(asked).toEqual([]);
  expect(localStorage).toHaveLength(0);
  expect(location.hash).toBe(`#${id}.secret`);
  shown("watch").click();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start());
  expect(shown("watch").hidden).toBe(true);
  expect(location.hash).toBe(`#${id}`);
  expect(asked.map(({ path }) => path)).toEqual(["open", "watch"]);
  const { key: kept, until } = keptNow();
  expect(until).toBe(Date.now() - 10 + hour);
  expect(kept).toMatch(/^[\w-]{43}$/);
  expect(asked[0]?.body).toEqual({ id, secret: "secret", key: kept });
  expect(asked[1]?.body).toMatchObject({ id, key: kept });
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
  void back().begin();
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
  void back().begin();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start({ suggest: true }));
  expect(text()).toContain("Fly it");
  await live.say({ kind: "ended" });
  expect(shown("message").textContent).toBe(endedText);
  expect(endedText).toBe("This link has ended.");
  expect(document.body.innerHTML).not.toMatch(/Fly it|Done|Fly the kite/);
  expect(document.title).toBe("Whaleshark");
  expect(localStorage).toHaveLength(0);
  expect(shown("quiet").hidden).toBe(true);
  expect(shown("suggest").hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(asked).toHaveLength(1);
});

test("it ends by itself when the time of the link is over", async () => {
  const page = back();
  page.take(start({ until: Date.now() + 500_000, left: 5000 }) as never);
  await vi.advanceTimersByTimeAsync(5001);
  expect(shown("message").textContent).toBe(endedText);
  expect(shown("items").children).toHaveLength(0);
});

test("a second browser reads that the link was opened already, and keeps no key", async () => {
  replies = { open: [{ status: 409 }] };
  await new Page(`#${id}.secret`).begin();
  shown("watch").click();
  await vi.advanceTimersByTimeAsync(10);
  expect(shown("message").textContent).toBe(openedText);
  expect(openedText).toBe("This link was opened in another browser already. Ask for a new one.");
  expect(localStorage).toHaveLength(0);
});

test("a second tab opens the link with the key of the first, which stays when that fails", async () => {
  const link = `#${id}.secret`;
  const live = stream();
  await new Page(link).begin();
  const [first, main] = [shown("watch"), document.body.innerHTML];
  document.body.innerHTML = main;
  await new Page(link).begin();
  replies = { open: [{ status: 200 }], watch: [{ status: 200, body: live.readable }] };
  first.click();
  await vi.advanceTimersByTimeAsync(10);
  const { key: kept } = keptNow();
  replies = { open: [{ status: 409 }], watch: [{ status: 429 }] };
  shown("watch").click();
  await vi.advanceTimersByTimeAsync(10);
  expect(asked.map(({ path, body: { key: sent } }) => [path, sent])).toEqual([
    ["open", kept],
    ["watch", kept],
    ["open", kept],
    ["watch", kept],
  ]);
  expect(keptNow().key).toBe(kept);
});

test("a wrong secret in the address does no harm to a key that works", async () => {
  const live = stream();
  keep(key);
  replies = { open: [{ status: 404 }], watch: [{ status: 200, body: live.readable }] };
  void new Page(`#${id}.wrong`).begin();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start());
  expect(shown("title").textContent).toBe("Fly the kite");
  expect(keptNow().key).toBe(key);
  expect(location.hash).toBe(`#${id}`);
});

test("a kept key that does not work either is let go, and the page says why", async () => {
  keep(key);
  replies = { open: [{ status: 409 }], watch: [{ status: 404 }] };
  void new Page(`#${id}.secret`).begin();
  await vi.advanceTimersByTimeAsync(10);
  expect(shown("message").textContent).toBe(openedText);
  expect(localStorage).toHaveLength(0);
});

test("it lets go of its own key alone", async () => {
  replies = { watch: [{ status: 404 }] };
  const page = back();
  keep("another");
  void page.begin();
  await vi.advanceTimersByTimeAsync(10);
  expect(shown("message").textContent).toBe(endedText);
  expect(keptNow().key).toBe("another");
});

test("a page asks the server although its link seems over, as the clock may have been wrong", async () => {
  const live = stream();
  keep(key, Date.now() - 1);
  replies = { watch: [{ status: 200, body: live.readable }] };
  void new Page(`#${id}`).begin();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start());
  expect(shown("title").textContent).toBe("Fly the kite");
  expect(keptNow()).toEqual({ key, until: Date.now() - 10 + hour });
});

test("without an answer a link that seems over says so and keeps its key, and old keys go", async () => {
  keep(key, Date.now() - 1);
  keep("old", Date.now() - 1, "guest-old");
  localStorage.setItem("guest-broken", "{");
  keep("other", Date.now() + hour, "guest-other");
  localStorage.setItem("else", "stays");
  void new Page(`#${id}`).begin();
  await vi.advanceTimersByTimeAsync(10);
  expect(shown("message").textContent).toBe(endedText);
  expect(asked).toHaveLength(1);
  expect(Object.keys(localStorage).sort()).toEqual(["else", name, "guest-other"]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(asked.length).toBeGreaterThan(1);
});

test("a page that is not served for a while keeps its key and asks again", async () => {
  const live = stream();
  replies = { watch: [{ status: 502 }, { status: 200, body: live.readable }] };
  void back().begin();
  await vi.advanceTimersByTimeAsync(1100);
  await live.say(start());
  expect(shown("title").textContent).toBe("Fly the kite");
});

test("a wrong link reads as one that ended, and part of a link asks for the whole", async () => {
  replies = { open: [{ status: 404 }] };
  await new Page(`#${id}.wrong`).begin();
  shown("watch").click();
  await vi.advanceTimersByTimeAsync(10);
  expect(shown("message").textContent).toBe(endedText);
  for (const part of ["", `#${id}`]) {
    await new Page(part).begin();
    expect(shown("message").textContent).toBe(partText);
    expect(shown("watch").hidden).toBe(true);
  }
  expect(asked).toHaveLength(1);
});

test("a page that lost the answer opens the link again with the same key, also after a reload", async () => {
  await new Page(`#${id}.secret`).begin();
  shown("watch").click();
  await vi.advanceTimersByTimeAsync(10);
  expect(location.hash).toBe(`#${id}.secret`);
  const { length } = asked;
  void new Page(location.hash).begin();
  await vi.advanceTimersByTimeAsync(10);
  expect(asked.length).toBeGreaterThan(length);
  expect(
    new Set(asked.map(({ path, body: { key: sent } }) => `${path} ${String(sent)}`)).size,
  ).toBe(1);
});

test("a browser that keeps nothing still watches", async () => {
  vi.stubGlobal("localStorage", undefined);
  const live = stream();
  replies = { open: [{ status: 200 }], watch: [{ status: 200, body: live.readable }] };
  await new Page(`#${id}.secret`).begin();
  shown("watch").click();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start());
  expect(shown("title").textContent).toBe("Fly the kite");
  expect(asked[1]?.body.key).toBe(asked[0]?.body.key);
});

test("without a connection it asks again from where it was, and forgets what it showed in a minute", async () => {
  const live = stream();
  replies = { watch: [{ status: 200, body: live.readable }] };
  void back().begin();
  await vi.advanceTimersByTimeAsync(10);
  await live.say(start());
  await live.end();
  await vi.advanceTimersByTimeAsync(1500);
  expect(asked[1]?.body).toEqual({ id, key, copy: "one", rev: 2 });
  expect(shown("items").children).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(shown("items").children).toHaveLength(0);
  expect(shown("title").textContent).toBe("");
});

test("a late update after a minute offline is replaced with a fresh conversation", async () => {
  const live = stream();
  const fresh = stream();
  replies.watch = [{ status: 200, body: live.readable }];
  void back().begin();
  await live.say(start());
  await live.end();
  await vi.advanceTimersByTimeAsync(54_000);
  replies.watch = [
    { status: 200, delay: 6000, body: `${JSON.stringify(start({ fresh: false, items: [] }))}\n` },
    { status: 200, body: fresh.readable },
  ];
  await vi.advanceTimersByTimeAsync(5000);
  expect(asked.at(-1)?.body).toEqual({ id, key, copy: "one", rev: 2 });
  expect(shown("items").textContent).toBe("Fly itDone");
  await vi.advanceTimersByTimeAsync(3000);
  expect(shown("items").children).toHaveLength(0);
  expect(shown("message").textContent).toContain("Trying again");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(asked.at(-1)?.body).toEqual({ id, key, rev: 0 });
  await fresh.say(start());
  expect(shown("items").textContent).toBe("Fly itDone");
  expect(shown("message").hidden).toBe(true);
});

test("a late failure to load earlier items cannot change a restored copy", async () => {
  const live = stream();
  const fresh = stream();
  const older = shown("older") as HTMLButtonElement;
  replies.watch = [{ status: 200, body: live.readable }];
  replies.older = [
    { status: 502, delay: 70_000 },
    { status: 200, delay: 10_000, body: JSON.stringify({ items: [], older: false }) },
  ];
  void back().begin();
  await live.say(start({ older: true }));
  older.click();
  await live.end();
  await vi.advanceTimersByTimeAsync(61_000);
  expect(shown("items").children).toHaveLength(0);
  replies.watch = [{ status: 200, body: fresh.readable }];
  await vi.advanceTimersByTimeAsync(5000);
  await fresh.say(start({ older: true }));
  expect(shown("items").textContent).toBe("Fly itDone");
  older.click();
  await vi.advanceTimersByTimeAsync(5000);
  expect(older.textContent).toBe("Show earlier");
  expect(older.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(older.hidden).toBe(true);
});

test("earlier items load on retry while the live connection stays quiet", async () => {
  const live = stream();
  replies.watch = [{ status: 200, body: live.readable }];
  void back().begin();
  await live.say(
    start({
      older: true,
      items: [{ n: 5, rev: 5, kind: "step", text: "e", state: "done" }],
    }),
  );
  shown("older").click();
  await live.say({ kind: "alive" });
  expect(shown("older").textContent).toBe("Try loading earlier messages again");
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
  expect(asked.at(-1)?.body).toEqual({ id, key, before: 5 });
  expect(shown("message").hidden).toBe(true);
  expect(shown("older").textContent).toBe("Show earlier");
  expect(shown("items").textContent).toBe("34e");
  expect(shown("older").hidden).toBe(true);
});

test("a suggestion is sent only where the link has it, and says what became of it", async () => {
  const page = back();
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
  expect(asked[0]?.body).toEqual({ id, key, text: "Turn left" });
  expect(words.value).toBe("");
  expect(shown("answer").textContent).toBe("The owner will see it.");
  words.value = "Turn right";
  shown("suggest").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(10);
  expect(words.value).toBe("Turn right");
  expect(shown("answer").textContent).toBe("Your last suggestion still waits for the owner.");
});
