import { expect, test } from "vite-plus/test";
import { SetupOutput } from "./output.ts";

function stream(signIn = true) {
  const events: { text: string; link?: string }[] = [];
  const output = new SetupOutput(signIn, (text, link) => events.push({ text, link }));
  return { output, events, latest: () => events.at(-1)?.link };
}

test("control sequences can span reads, CR replaces a line, CRLF ends it", () => {
  const { output, events } = stream();
  output.push("a\x1b[3");
  output.push("1m!\x1b[0m\x07\x00\r");
  output.push("\nold\rnew\x1b]8;;https://hidden");
  output.push("\x1b\\ label\x1b]8;;\x07\n\x1b(B\u009b1mX\tY");
  expect(events.map((e) => e.text).join("")).toBe("a!\nnew label\nXY");
  output.push("\r");
  output.push("done");
  expect(output.text).toBe("a!\nnew label\ndone");
  output.push("\x1bP" + "x".repeat(300000) + "\x1b\\safe");
  expect(output.text).toBe("a!\nnew label\ndonesafe");
});

test("the last 256 KiB and each 64 KiB event end on UTF-8 boundaries", () => {
  const { events, output } = stream(false);
  const text = "a".repeat(65535) + "🐟" + "é".repeat(131071) + "!";
  output.push(text);
  expect(events.map((e) => e.text).join("")).toBe(text);
  expect(Math.max(...events.map((e) => Buffer.byteLength(e.text)))).toBe(65536);
  expect(output.text).toBe("é".repeat(131071) + "!");
  output.push("x");
  expect(Buffer.byteLength(output.text)).toBe(262144);
  output.push("\rdone");
  expect(output.text).toBe("done");
});

test("only the newest complete HTTPS address, including the very last one", () => {
  const { output, latest } = stream();
  output.push("visit htt");
  output.push("ps://example.org/auth?code=abc");
  expect(latest()).toBeUndefined();
  output.push("def\r");
  output.push("\nhttp://other.org https://:123/ ");
  expect(latest()).toBe("https://example.org/auth?code=abcdef");
  const exact = "https://x/" + "a".repeat(2038);
  output.push(exact + " ");
  expect(latest()).toBe(exact);
  output.push(exact + "x https://x/" + "a".repeat(262144));
  output.push("https://suffix/ ");
  expect(latest()).toBe(exact);
  output.push("see https://example.org/last");
  expect(latest()).toBe(exact);
  output.end();
  expect(latest()).toBe("https://example.org/last");
  const install = stream(false);
  install.output.push(exact + " ");
  expect(install.latest()).toBeUndefined();
});

test("a dropped tab still terminates a link, even in a separate read", () => {
  const { output, latest } = stream();
  output.push("https://example.org/auth");
  output.push("\t");
  expect(latest()).toBe("https://example.org/auth");
  output.push("instruction");
  expect(latest()).toBe("https://example.org/auth");
  expect(output.text).not.toContain("\t");
});

test("replacements work across reads and split CRLF retains the preceding line", () => {
  let live = "";
  const replacements: (true | undefined)[] = [];
  const output = new SetupOutput(false, (text, _link, replace) => {
    replacements.push(replace);
    if (replace) live = live.slice(0, live.lastIndexOf("\n") + 1);
    live += text;
  });
  for (const chunk of ["begin\r", "\nold", "\r", "new\r", "\n10%", "\r20%", "\r30%\n"]) {
    output.push(chunk);
    expect(live).toBe(output.text);
  }
  expect(live).toBe("begin\nnew\n30%\n");
  expect(replacements).toEqual([undefined, undefined, true, undefined, true, true]);
  output.push("old\rnew");
  expect(replacements.at(-1)).toBeUndefined();
});

test.each(['"', "'", "<", ">", "\r"])("a link ends at %j even when replaced", (end) => {
  const { output, latest } = stream();
  output.push('visit "https://example.org/b' + end);
  expect(latest()).toBe("https://example.org/b");
  output.push("progress ");
  expect(latest()).toBe("https://example.org/b");
});
