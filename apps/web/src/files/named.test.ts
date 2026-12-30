import { expect, test, vi } from "vite-plus/test";
import { failed, ok } from "../sessions";
import { mostNamesAtOnce, NamedFiles } from "./named";

const settle = () => new Promise((resolve) => setTimeout(resolve));

test("names wanted together are asked for once, and a found one is not asked for again", async () => {
  const locate = vi.fn(async (names: string[]) =>
    ok(names.map((name) => (name === "a.ts" ? "src/a.ts" : null))),
  );
  const files = new NamedFiles(locate);
  const heard = vi.fn();
  files.subscribe(heard);
  for (const name of ["a.ts", "b.ts", "a.ts"]) files.want(name, 1);
  expect(files.pathOf("a.ts")).toBeNull();
  await settle();
  files.want("a.ts", 1);
  files.want("b.ts", 1);
  await settle();
  expect(locate.mock.calls).toEqual([[["a.ts", "b.ts"]]]);
  expect(files.pathOf("a.ts")).toBe("src/a.ts");
  expect(files.pathOf("b.ts")).toBeNull();
  expect(heard).toHaveBeenCalledTimes(1);
});

test("a name without a file is asked for again later", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const locate = vi.fn(async (names: string[]) => ok(names.map(() => null)));
    const files = new NamedFiles(locate);
    files.want("new.ts", 1);
    await settle();
    vi.setSystemTime(Date.now() + 11_000);
    files.want("new.ts", 1);
    await settle();
    expect(locate).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("many names go in several requests, and an older server is asked only once on a connection", async () => {
  const sizes: number[] = [];
  const many = new NamedFiles(async (names) => {
    sizes.push(names.length);
    return ok(names);
  });
  for (let i = 0; i < mostNamesAtOnce + 1; i++) many.want(`${i}.ts`, 1);
  await settle();
  expect(sizes).toEqual([mostNamesAtOnce, 1]);

  const locate = vi.fn(async () => failed<never>("Too old", "unknown_method"));
  const old = new NamedFiles(locate);
  old.want("a.ts", 1);
  await settle();
  old.want("b.ts", 1);
  await settle();
  expect(locate).toHaveBeenCalledTimes(1);
  old.want("b.ts", 2);
  await settle();
  expect(locate).toHaveBeenCalledTimes(2);
});

test("answers share the first lookup on an older server and try again after reconnecting", async () => {
  const locate = vi.fn(async (names: string[]) => ok(names));
  locate.mockResolvedValueOnce(failed("Too old", "unknown_method"));
  const server = { connection: null };
  const first = new NamedFiles(locate, server);
  const second = new NamedFiles(locate, server);
  first.want("a.ts", 1);
  second.want("b.ts", 1);
  await settle();
  expect(locate).toHaveBeenCalledTimes(1);
  first.want("a.ts", 2);
  second.want("b.ts", 2);
  await settle();
  expect(first.pathOf("a.ts")).toBe("a.ts");
  expect(second.pathOf("b.ts")).toBe("b.ts");
});

test("what was found stays until a new connection answers, and a late old answer is left out", async () => {
  const replies: ((found: (string | null)[]) => void)[] = [];
  const files = new NamedFiles(
    () => new Promise((resolve) => replies.push((found) => resolve(ok(found)))),
  );
  files.want("a.ts", 1);
  await settle();
  replies[0]!(["src/a.ts"]);
  await settle();
  files.want("b.ts", 1);
  await settle();
  files.want("a.ts", 2);
  files.want("b.ts", 2);
  await settle();
  expect(files.pathOf("a.ts")).toBe("src/a.ts");
  replies[1]!(["old/b.ts"]);
  await settle();
  expect(files.pathOf("b.ts")).toBeNull();
  replies[2]!([null, "new/b.ts"]);
  await settle();
  expect(files.pathOf("a.ts")).toBeNull();
  expect(files.pathOf("b.ts")).toBe("new/b.ts");
});
