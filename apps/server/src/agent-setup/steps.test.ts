import headless from "@xterm/headless";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { SetupStep } from "@whaleshark/protocol";
import { TestClock } from "../test-sessions.ts";
import { SetupSteps } from "./steps.ts";

function reader() {
  const clock = new TestClock();
  const write = vi.spyOn(headless.Terminal.prototype, "write");
  onTestFinished(() => write.mockRestore());
  const seen: SetupStep[] = [];
  const steps = new SetupSteps({ clock, onStep: (step) => seen.push(step) });
  return {
    steps,
    seen,
    show: async (text: string) => {
      steps.push(text);
      clock.advance(200);
      const terminal = write.mock.contexts.at(-1) as headless.Terminal;
      await new Promise<void>((resolve) => {
        terminal.write("", resolve);
      });
      return seen.at(-1);
    },
    wait: () => {
      clock.advance(3000);
      return seen.at(-1);
    },
  };
}

const bar = "\x1b[90m│\x1b[39m";
const framedList = (at: number, names: string[]) =>
  `\x1b[36m◆\x1b[39m  Select login method\r\n` +
  names
    .map((name, i) => `${bar}  ${i === at ? "\x1b[32m●\x1b[39m" : "\x1b[2m○\x1b[22m"} ${name}\r\n`)
    .join("") +
  "\x1b[36m└\x1b[39m\r\n";

test("an address with a line to paste, wrong once and then asked again", async () => {
  const { show, steps } = reader();
  const ask = { kind: "line", question: "Paste the code from the page here", secret: true };
  expect(
    await show(
      "Opening browser…\r\nIf it did not open, visit:\r\nhttps://example.org/auth?X-ABCD-EFGH\r\nPaste code here if prompted > ",
    ),
  ).toEqual({ step: 1, ask });
  steps.answered();
  expect(await show("wrong\r\r\n")).toEqual({ step: 2 });
  expect(await show("Paste code here if prompted > ")).toEqual({ step: 3, ask });
});

test("a question above the line that the cursor is on", async () => {
  const { show, steps, wait } = reader();
  const step = await show(
    `Open this URL:\r\n\r\n  https://example.org/${"a".repeat(300)}\r\n\r\nPaste the authorization code and press Enter:\r\n`,
  );
  expect(step?.ask).toEqual({
    kind: "line",
    question: "Paste the code from the page here",
    secret: true,
  });
  steps.answered();
  expect(wait()).toEqual({ step: 2 });
});

test.each([
  [
    "To authenticate, visit https://example.org/device and enter code 49AD-7968\r\nWaiting…\r\n",
    "49AD-7968",
  ],
  [
    "1. Open https://example.org/X-Y\r\n2. Enter this one-time code (expires soon)\r\n   \x1b[94mHX2O-BCHFU\x1b[0m\r\n",
    "HX2O-BCHFU",
  ],
  [
    `${bar}\r\n●  Enter code: C4CB-5323\r\n${bar}\r\n●  https://example.org/device\r\n`,
    "C4CB-5323",
  ],
  ["Open https://example.org/device and enter code: AB12CD34\r\n", "AB12CD34"],
])("a one-time code: %j", async (text, code) => {
  const { show, seen, wait } = reader();
  expect(await show(text)).toEqual({ step: 1, code });
  wait();
  expect(seen).toHaveLength(1);
});

test("a framed list is answered with arrows from the row it points at", async () => {
  const { show, steps } = reader();
  const names = ["Account", "Device code", "API key"];
  const ask = { kind: "choice", question: "Select login method", options: names };
  expect(await show("┌  Connect\r\n" + framedList(1, names))).toEqual({ step: 1, ask });
  expect(steps.keys(1, 0)).toBe("\x1b[A\r");
  expect(steps.keys(1, 1)).toBe("\r");
  expect(steps.keys(1, 2)).toBe("\x1b[B\r");
  expect(steps.keys(1, 3)).toBeUndefined();
  expect(steps.keys(0, 0)).toBeUndefined();
  steps.answered();
  expect(
    await show(`\x1b[6A\x1b[J◇  Select login method\r\n${bar}  API key\r\n◒  Starting`),
  ).toEqual({ step: 2 });
  expect(
    await show(`\r\n${bar}\r\n◆  Enter your API key\r\n${bar}  \x1b[7m\x1b[8m_\x1b[0m\r\n└\r\n`),
  ).toEqual({ step: 3, ask: { kind: "line", question: "Paste your API key here", secret: true } });
});

test("a list that points with an arrow, and a line that may stay empty", async () => {
  const { show, steps } = reader();
  const list =
    "Choose a sign-in method\r\n▶ \x1b[1mOne\x1b[0m\r\n  Two\r\n\r\nSelect ↑/↓ | Continue Enter\r\n";
  expect((await show(list))?.ask).toEqual({
    kind: "choice",
    question: "Choose a sign-in method",
    options: ["One", "Two"],
  });
  steps.answered();
  expect((await show("\x1b[5F\x1b[J✓ One\r\nDomain (blank for example.org): "))?.ask).toEqual({
    kind: "line",
    question: "Domain (blank for example.org)",
    secret: false,
    optional: true,
  });
});

test("a yes or no question", async () => {
  const { show, steps } = reader();
  const step = await show("No keychain. Store token in plaintext config file? (y/N) ");
  expect(step?.ask).toEqual({
    kind: "choice",
    question: "No keychain. Store token in plaintext config file?",
    options: ["Yes", "No"],
  });
  expect(steps.keys(1, 0)).toBe("y\r");
  expect(steps.keys(1, 1)).toBe("n\r");
});

test("something it does not know is said only after a quiet time", async () => {
  const { show, wait } = reader();
  expect(await show("Press the key that matches the picture\r\n")).toBeUndefined();
  expect(wait()).toEqual({ step: 1, ask: { kind: "unknown" } });
  expect(await show("Waiting for the browser...\r\n")).toEqual({ step: 2 });
});

test("the last words of a sign-in that failed", async () => {
  const plain = reader();
  await plain.show("Finishing…\r\nCouldn't log in: that code wasn't accepted.\r\n");
  await plain.steps.end(true);
  expect(plain.seen.at(-1)).toEqual({
    step: 1,
    problem: "Couldn't log in: that code wasn't accepted.",
  });
  const framed = reader();
  await framed.show(`■  Integration not found: nosuch\r\n${bar}\r\n└  Failed\r\n`);
  await framed.steps.end(true);
  expect(framed.seen.at(-1)?.problem).toBe("Integration not found: nosuch");
  const good = reader();
  await good.show("Done\r\n");
  await good.steps.end(false);
  expect(good.seen).toEqual([]);
});

test.each([
  "Paste the code or the address you were sent to",
  "Enter your organisation",
  "Enter the API key of the proxy",
])("a line that is not known keeps the agent's words: %s", async (words) => {
  const { show } = reader();
  expect((await show(`${words}: `))?.ask).toMatchObject({ kind: "line", question: words });
});
