import { afterEach, expect, test, vi } from "vite-plus/test";
import { startTokenizer, type TokenizerAnswer, type TokenizerRequest } from "./tokenizer";

const tokenizedInPage = vi.hoisted(() => vi.fn());
vi.mock("./tokenize", () => ({
  languageNames: new Map([["ts", "In the page"]]),
  tokenize: tokenizedInPage,
}));

class FakeWorker extends EventTarget {
  static last: FakeWorker;
  asked: TokenizerRequest[] = [];
  terminate = vi.fn();
  constructor() {
    super();
    FakeWorker.last = this;
  }
  postMessage(request: TokenizerRequest) {
    this.asked.push(request);
  }
  answer(data: TokenizerAnswer) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

const ended = vi.fn();

const coloured = (content: string) => [[{ content, className: "text-syn-kw" }]];

afterEach(() => {
  vi.unstubAllGlobals();
  tokenizedInPage.mockReset();
  ended.mockReset();
});

test("code is coloured in the worker and none of it in the page, whatever order the answers come in", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const starting = startTokenizer(ended);
  const worker = FakeWorker.last;
  worker.answer({ kind: "ready", names: new Map([["ts", "TypeScript"]]) });
  const tokenizer = await starting;
  expect(tokenizer.names.get("ts")).toBe("TypeScript");

  const first = tokenizer.tokenize("ts", "let a");
  const second = tokenizer.tokenize("zorblang", "b");
  const third = tokenizer.tokenize("ts", "let c");
  const [a, b, c] = worker.asked.map(({ id }) => id);
  worker.answer({ kind: "code", id: c!, code: coloured("let c") });
  worker.answer({ kind: "failed", id: a! });
  worker.answer({ kind: "code", id: b!, code: null });

  await expect(first).rejects.toThrow();
  expect(await second).toBeNull();
  expect(await third).toEqual(coloured("let c"));
  expect(worker.asked.map(({ text }) => text)).toEqual(["let a", "b", "let c"]);
  expect(tokenizedInPage).not.toHaveBeenCalled();
});

test("code is coloured in the page where a worker cannot start", async () => {
  tokenizedInPage.mockResolvedValue(coloured("let a"));
  vi.stubGlobal("Worker", FakeWorker);
  const starting = startTokenizer(ended);
  FakeWorker.last.dispatchEvent(new Event("error"));
  expect(await (await starting).tokenize("ts", "let a")).toEqual(coloured("let a"));
  expect(FakeWorker.last.terminate).toHaveBeenCalledOnce();
  expect(ended).not.toHaveBeenCalled();

  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        throw new Error("Not allowed here");
      }
    },
  );
  expect((await startTokenizer(ended)).names.get("ts")).toBe("In the page");
});

test("the worker answers with the names first, then with each code as the tokenizer gives it", async () => {
  tokenizedInPage.mockResolvedValueOnce(coloured("let a")).mockRejectedValueOnce(new Error("no"));
  const scope = new EventTarget() as EventTarget & { postMessage(data: TokenizerAnswer): void };
  const answers: TokenizerAnswer[] = [];
  scope.postMessage = (data) => answers.push(data);
  vi.stubGlobal("self", scope);
  await import("./tokenize.worker");
  for (const id of [1, 2])
    scope.dispatchEvent(new MessageEvent("message", { data: { id, lang: "ts", text: "let a" } }));
  await vi.waitFor(() => expect(answers).toHaveLength(3));
  expect(answers).toEqual([
    { kind: "ready", names: new Map([["ts", "In the page"]]) },
    { kind: "code", id: 1, code: coloured("let a") },
    { kind: "failed", id: 2 },
  ]);
});

test("a worker that ends leaves no code waiting, and the next code starts another", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const { highlight } = await import("./highlight");
  const ready = () => FakeWorker.last.answer({ kind: "ready", names: new Map() });

  const waiting = [highlight("ts", "let a"), highlight("ts", "let b")];
  const first = FakeWorker.last;
  ready();
  await vi.waitFor(() => expect(first.asked).toHaveLength(2));
  first.dispatchEvent(new Event("error"));
  expect(await Promise.all(waiting)).toEqual([null, null]);
  expect(first.terminate).toHaveBeenCalledOnce();

  const again = highlight("ts", "let a");
  const second = FakeWorker.last;
  expect(second).not.toBe(first);
  ready();
  await vi.waitFor(() => expect(second.asked).toHaveLength(1));
  second.answer({ kind: "code", id: second.asked[0]!.id, code: coloured("let a") });
  expect(await again).toEqual(coloured("let a"));
});
