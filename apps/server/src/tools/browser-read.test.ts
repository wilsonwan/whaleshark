import { BrowserReadError, permissionModes, type BrowserReadResult } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import type { ClientRequester } from "../connection.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { browserRead, browserResult } from "./browser-read.ts";
import {
  agentClosedText,
  cancelledText,
  endCalls,
  needsTurnText,
  turnEndedText,
  turnStoppedText,
} from "./calls.ts";
import { encodedBytes, listed, maxResultBytes, maxSchemaBytes } from "./catalogue.ts";
import { catalogueOf, findMatches } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { setup } from "./test-session-tools.ts";

const name = "browser_read";
const page: Extract<BrowserReadResult, { part: "text" }> = {
  part: "text",
  url: "http://127.0.0.1/",
  title: "A test fixture",
  text: "A private example",
  next: null,
  truncated: false,
};
const generation = "1a".repeat(16);
const features = ["clientRequests"];

test("visible text is discoverable, pre-allowed and scoped to the current turn", () => {
  const catalogue = catalogueOf(firstTools());
  expect(catalogue.preAllowed).toContain(name);
  expect(catalogue.entries.get(name)).toMatchObject({
    core: false,
    area: "browser",
    askFirst: false,
    needsTurn: true,
  });
  expect(findMatches(name, firstTools()).names[0]).toBe(name);
  expect(listed(browserRead).inputSchema).toMatchObject({
    additionalProperties: false,
    properties: { part: { maxLength: 7 }, from: { minimum: 0, maximum: 1_048_576 } },
  });
  expect(encodedBytes(listed(browserRead).inputSchema)).toBeLessThanOrEqual(maxSchemaBytes);
});

test.each(permissionModes)(
  "a %s grant still requires a running turn and a shared pane",
  async (mode) => {
    const { caller, sessions, call, browser, logs, start } = setup({ mode });
    expect(await call(name, {})).toEqual({ error: needsTurnText });
    sessions.send({ session: caller, text: "read" });
    const read = vi.fn<ClientRequester["read"]>(async () => page);
    browser.announce({ session: start(), generation, shared: true }, { features, read });
    expect(await call(name, {})).toMatchObject({
      error: expect.stringMatching(/^browser_not_shared: .*open Browser/),
    });
    expect(read).not.toHaveBeenCalled();
    browser.announce({ session: caller, generation, shared: true }, { features, read });
    for (const bad of [
      { from: -1 },
      { from: 0.5 },
      { from: 1_048_577 },
      { part: "html" },
      { session: caller },
      { machine: "test" },
      { selector: "body" },
      { script: "private script" },
      { target: "private target" },
      { [generation]: page.text },
    ])
      expect(await call(name, bad)).toEqual({ error: browserRead.invalidInput });
    expect(read).not.toHaveBeenCalled();
    expect(await call(name, {})).toEqual({ text: JSON.stringify(page) });
    expect(read.mock.calls[0]![0]).toEqual({ part: "text", from: 0, session: caller, generation });
    expect(await call(name, { part: "text", from: 1_048_576 })).toEqual({
      text: JSON.stringify(page),
    });
    expect(read.mock.calls[1]![0].from).toBe(1_048_576);
    read.mockRejectedValueOnce(new Error(page.text));
    expect(await call(name, {})).toEqual({ error: new BrowserReadError().message });
    read.mockRejectedValueOnce(new BrowserReadError("timed_out"));
    expect(await call(name, {})).toEqual({ error: new BrowserReadError("timed_out").message });
    const lines = logs.filter((line) => line.includes("Tool call in session"));
    expect(lines).toHaveLength(16);
    for (const value of [
      generation,
      page.title,
      page.text,
      page.url,
      "private script",
      "private target",
    ])
      expect(lines.join("")).not.toContain(value);
  },
);

test.each([turnStoppedText, turnEndedText, agentClosedText, cancelledText])(
  "the desktop read is cancelled when %s",
  async (reason) => {
    const { grant, browser, call, running, tokens } = setup();
    const session = await running();
    const controller = new AbortController();
    let release!: (value: BrowserReadResult) => void;
    const wait = new Promise<BrowserReadResult>((resolve) => {
      release = resolve;
    });
    const read = vi.fn<ClientRequester["read"]>(() => wait);
    browser.announce({ session, generation, shared: true }, { features, read });
    const pending = call(name, {}, session, controller.signal);
    await Promise.resolve();
    const current = grant(session);
    expect(current.running.size).toBe(1);
    if (reason === agentClosedText) tokens.remove(current);
    if (reason === cancelledText) controller.abort();
    else endCalls(current, reason, (call) => call.needsTurn);
    expect(read.mock.calls[0]![1].aborted).toBe(true);
    release(page);
    expect(await pending).toEqual({ error: reason });
    expect(current.running.size).toBe(0);
  },
);

function result(changes: Partial<typeof page>, secret: string) {
  const secrets = new GivenSecrets();
  secrets.add(1, secret);
  const text = browserResult({ ...page, ...changes }, 3, secrets);
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(maxResultBytes);
  const answer = JSON.parse(text) as typeof page;
  expect(Array.from(answer.text).length).toBeLessThanOrEqual(6000);
  return answer;
}

test("redaction and withheld suffixes use offsets in original code points", () => {
  const secret = "🐋abcde";
  const title = secret;
  const url = page.url + secret;
  const text = secret + "🐋x🐋ab";
  expect(result({ title, url, text, next: 14, truncated: true }, secret)).toEqual({
    ...page,
    title: "[secret]",
    url: page.url + "[secret]",
    text: "[secret]🐋x",
    next: 11,
    truncated: true,
  });
  expect(result({ text: "🐋ab", next: 6, truncated: true }, secret)).toMatchObject({
    text: "",
    next: null,
    truncated: true,
  });
  expect(result({ text: "🐋ab", truncated: true }, secret)).toMatchObject({
    text: "",
    next: null,
    truncated: true,
  });
  expect(result({ text: "🐋ab" }, secret)).toMatchObject({
    text: "🐋ab",
    next: null,
    truncated: false,
  });
});

test("scrubbed metadata, escaped characters and four-byte text still fit one JSON result", () => {
  const answer = result(
    { text: '"\\🐋ab'.repeat(900), url: "ab".repeat(700), title: "ab".repeat(60) },
    "ab",
  );
  expect(answer.next).toBeGreaterThan(3);
  expect(answer.truncated).toBe(true);
  expect(answer.text).not.toContain("ab");
  expect(answer.text.replaceAll("[secret]", "ab")).toBe(
    Array.from('"\\🐋ab'.repeat(900))
      .slice(0, answer.next! - 3)
      .join(""),
  );
  const repeated = result({ text: "ab".repeat(2000) }, "ab");
  expect(repeated.title).toBe(page.title);
  expect(repeated.url).toBe(page.url);
  expect(repeated.text).toBe("[secret]".repeat(750));
  expect(repeated.next).toBe(1503);
});
