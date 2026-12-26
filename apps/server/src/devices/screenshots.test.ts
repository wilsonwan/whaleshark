import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { Screenshots } from "./screenshots.ts";

const hour = 60 * 60_000;
const picture = (text: string) => Buffer.from(text);

function setup(storedBytes?: number) {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-screenshots-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const clock = new TestClock();
  const screenshots = new Screenshots({
    dataDir,
    uid: process.getuid?.() ?? 1000,
    clock,
    log: () => {},
    fail: (error) => {
      throw error;
    },
    ...(storedBytes && { storedBytes }),
  });
  const folder = join(dataDir, "screenshots");
  const keep = (text: string, session = "one") => {
    clock.advance(1);
    return screenshots.keep(session, picture(text))!;
  };
  return { clock, screenshots, folder, keep };
}

test("only the session that took a picture has it, in private files", () => {
  const { screenshots, folder, keep } = setup();
  const id = keep("a");
  expect(id).toMatch(/^shot-[0-9a-f]{12}$/);
  expect(screenshots.take("one", id)).toEqual(picture("a"));
  expect(screenshots.take("two", id)).toBeUndefined();
  expect(screenshots.take("one", `../one/${id}`)).toBeUndefined();
  const [name] = readdirSync(join(folder, "one"));
  expect(statSync(join(folder, "one")).mode & 0o777).toBe(0o700);
  expect(statSync(join(folder, "one", name!)).mode & 0o777).toBe(0o600);
});

test("a picture goes after a day, and with its session", () => {
  const { clock, screenshots, keep } = setup();
  const old = keep("a");
  screenshots.start();
  onTestFinished(() => screenshots.stop());
  clock.advance(12 * hour);
  const young = keep("b");
  const other = keep("c", "two");
  clock.advance(12 * hour);
  expect(screenshots.take("one", old)).toBeUndefined();
  expect(screenshots.take("one", young)).toEqual(picture("b"));
  screenshots.removeSessions(["one"]);
  expect(screenshots.take("one", young)).toBeUndefined();
  expect(screenshots.take("two", other)).toEqual(picture("c"));
});

test("the oldest go when there are too many, or no room", () => {
  const many = setup();
  const ids = Array.from({ length: 101 }, () => many.keep("a"));
  expect(many.screenshots.take("one", ids[0]!)).toBeUndefined();
  expect(many.screenshots.take("one", ids[1]!)).toEqual(picture("a"));

  const small = setup(3);
  const [first, second] = [small.keep("ab"), small.keep("cd", "two")];
  expect(small.screenshots.take("one", first)).toBeUndefined();
  expect(small.screenshots.take("two", second)).toEqual(picture("cd"));
  expect(small.screenshots.keep("one", picture("abcd"))).toBeUndefined();
});

test.skipIf(process.getuid?.() === 0)(
  "an unreadable folder does not stop startup or hourly cleanup",
  () => {
    const h = setup();
    const id = h.keep("a");
    const other = h.keep("b", "two");
    const folder = join(h.folder, "one");
    chmodSync(folder, 0o000);
    try {
      h.screenshots.start();
      onTestFinished(() => h.screenshots.stop());
      h.clock.advance(24 * hour);
      expect(h.screenshots.take("two", other)).toBeUndefined();
    } finally {
      chmodSync(folder, 0o700);
    }
    expect(h.screenshots.take("one", id)).toEqual(picture("a"));
  },
);
