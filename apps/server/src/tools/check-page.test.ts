import { expect, test, vi } from "vite-plus/test";
import type { VisualCheckResult } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { VisualCheckAnswer, VisualChecks } from "../visual-checks.ts";
import type { ToolCall, ToolOutcome } from "./catalogue.ts";
import { checkPage } from "./check-page.ts";

const drawn: VisualCheckResult = {
  state: "drawn",
  scheme: "dark",
  errors: [],
  moreErrors: 0,
  height: 300,
  contentWidth: 360,
  picture: "/9j/AAAA",
};

function setup(answer: VisualCheckAnswer = drawn) {
  const check = vi.fn<VisualChecks["check"]>(async () => answer);
  const findPage = vi.fn();
  const run = (input: object = {}, others: object = {}) =>
    checkPage.run({
      session: "s",
      input: checkPage.input.parse({ page: "p", ...input }),
      signal: new AbortController().signal,
      sessions: { findPage },
      visuals: { check },
      ...others,
    } as unknown as ToolCall<unknown>) as Promise<ToolOutcome>;
  const facts = async (input?: object, others?: object) => {
    const outcome = await run(input, others);
    if (!("text" in outcome)) throw new Error(outcome.error);
    return JSON.parse(outcome.text) as Record<string, unknown>;
  };
  return { check, findPage, run, facts };
}

test("a check asks for the phone's width and a small picture unless told otherwise", async () => {
  const { check, run } = setup();
  await run();
  await run({ width: "desktop", scheme: "light", picture: false });
  expect(check.mock.calls.map(([params]) => params)).toEqual([
    { session: "s", page: "p", width: 360, pictureHeight: 1200, scheme: undefined },
    { session: "s", page: "p", width: 760, pictureHeight: 0, scheme: "light" },
  ]);
});

test("a good page gives its height and its picture", async () => {
  const { run } = setup();
  expect(await run()).toEqual({
    text: JSON.stringify({
      width: 360,
      scheme: "dark",
      height: 300,
      cut_off_in_reply: false,
      scrolls_sideways: false,
      page_errors: "none",
      picture: "The whole page.",
    }),
    picture: "/9j/AAAA",
  });
});

test.each([
  ["phone", 460, false],
  ["phone", 461, "Only the first 400 px show until it is opened."],
  ["desktop", 520, false],
  ["desktop", 521, "Only the first 460 px show until it is opened."],
])("on the %s a page of %i px is cut as the reply cuts it", async (width, height, cut) => {
  const { facts } = setup({ ...drawn, height });
  expect((await facts({ width })).cut_off_in_reply).toBe(cut);
});

test("a wide, tall page without a picture says so", async () => {
  const { facts, run } = setup({ ...drawn, height: 1300, contentWidth: 500 });
  expect(await facts()).toMatchObject({
    scrolls_sideways: "The content is 500 px wide.",
    picture: "The first 1200 px.",
  });
  const none = setup({ ...drawn, picture: null });
  expect(await none.facts()).toMatchObject({ height: 300, picture: "The app could not make one." });
  expect(await none.run()).not.toHaveProperty("picture");
  expect(await run({ picture: false })).toHaveProperty("text");
});

test("the page's messages are cleaned, scrubbed and marked as the page's", async () => {
  const errors = [{ text: "a\nb\u202ec\u2028d token", line: 12 }, { text: "x".repeat(298) + "to" }];
  const { facts } = setup({ ...drawn, errors, moreErrors: 4 });
  const conversation = {
    scrub: (_session: string, text: string) => text.replaceAll("token", "[secret]"),
    heldTail: (_session: string, text: string) => (text.endsWith("to") ? 2 : 0),
  };
  const seen = await facts({}, { conversation });
  expect(seen.untrusted_messages_from_the_page).toEqual([
    "line 12: a b c d [secret]",
    "x".repeat(298),
  ]);
  expect(seen.more_messages).toBe(4);
  expect(seen).not.toHaveProperty("page_errors");
});

test.each(["unresponsive", "stopped", "blocked"] as const)(
  "a page that ends as %s tells why, with its messages",
  async (state) => {
    const { facts } = setup({ state, scheme: "dark", errors: [{ text: "Bad" }], moreErrors: 0 });
    expect(await facts()).toEqual({
      problem: expect.stringContaining("stopped"),
      untrusted_messages_from_the_page: ["Bad"],
    });
  },
);

test.each(["no-app", "timed-out", "too-many"] as const)(
  "%s is a plain answer to go on with",
  async (answer) => {
    expect(await setup(answer).run()).toEqual({ text: expect.stringMatching(/go on without/) });
  },
);

test("a page the session does not have is not looked for in an app", async () => {
  const { check, findPage, run } = setup();
  findPage.mockImplementation(() => {
    throw new MethodError("not_found", "This session has no such page.");
  });
  expect(await run()).toEqual({ error: "not_found: This session has no such page." });
  expect(check).not.toHaveBeenCalled();
});
