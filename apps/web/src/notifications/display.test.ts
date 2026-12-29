import { expect, test, vi } from "vite-plus/test";
import * as paths from "../git/paths";
import { automationLines, changeLines, display, guestLines, lines } from "./display";
import { notificationChoices } from "./settings";

const defaults = notificationChoices();

const base = { id: "a", session: "b", at: 0 };
const request = (kind: string) => ({
  ...base,
  cause: "needs-you",
  request: { kind, id: "private-id" },
});
const finish = { ...base, cause: "finished", request: null };
const failure = { ...finish, cause: "failed" };
const normal = (words: string, silent = false) => ({ words, silent, urgency: "normal" });

test.each([
  [request("approval"), true, false, false, normal("Needs you: Approval")],
  [request("trust"), false, true, false, normal("Needs you: Trust")],
  [request("secret"), false, false, false, normal("Needs you: Secret")],
  [request("question"), true, false, false, normal("Needs you: Question")],
  [request("later"), false, false, false, normal("Needs you")],
  [request("approval"), true, true, false, undefined],
  [request("question"), false, false, true, normal("Needs you: Question", true)],
  [request("question"), true, false, true, undefined],
  [finish, false, true, false, { words: "Finished", silent: true, urgency: "low" }],
  [finish, true, false, false, undefined],
  [finish, false, false, true, undefined],
  [failure, true, false, false, { words: "Failed", silent: false, urgency: "low" }],
  [failure, true, true, false, undefined],
  [failure, false, false, true, undefined],
  [{ ...finish, cause: "future" }, false, false, false, undefined],
] as const)(
  "display with native focus, including child views (case %#)",
  (item, focus, open, first, expected) => {
    expect(display(item, focus, open, first, defaults)).toEqual(expected);
  },
);

test("settings distinguish question from every other request and cannot unmute the first list", () => {
  const settings = {
    approval: "off",
    question: "sound",
    finished: "sound",
    failed: "quiet",
    automation: "off",
  } as const;
  expect(display(request("secret"), false, false, false, settings)).toBeUndefined();
  expect(display(request("future"), false, false, false, settings)).toBeUndefined();
  expect(display(request("question"), false, false, true, settings)?.silent).toBe(true);
  expect(display(failure, true, false, false, settings)?.silent).toBe(true);
  expect(display(finish, true, false, false, settings)?.silent).toBe(false);
});

test("visible single-line text preserves literal markup and cuts by code point after expansion", () => {
  expect(lines({ title: "" }, "Failed", "<b>&\n\u200b", "p\u2028\u2029\u202e")).toEqual({
    title: "New session",
    body: "Failed · <b>&\\n[U+200B] · p[U+2028][U+2029][U+202E]",
  });
  const plain = vi.spyOn(paths, "plainText");
  try {
    const long = "🐋".repeat(5000);
    const value = lines({ title: "\t\u202e" + long }, "Failed", "\u200b" + long, long);
    expect(value.title).toBe("\\t[U+202E]" + "🐋".repeat(89) + "…");
    expect(value.body).toBe("Failed · [U+200B]" + "🐋".repeat(182) + "…");
    expect(plain.mock.calls.map(([s]) => Array.from(s).length)).toEqual([101, 201, 201]);
    expect(lines({ title: "🐋".repeat(100) }, "F", "m", "x".repeat(192))).toEqual({
      title: "🐋".repeat(100),
      body: "F · m · " + "x".repeat(192),
    });
  } finally {
    plain.mockRestore();
  }
});

test("a failed automation run is shown unless switched off, and not on first connecting", () => {
  const automation = {
    id: "n",
    schedule: "a".repeat(22),
    cause: "automation-failed",
    request: null,
    at: 0,
  };
  expect(display(automation, true, false, false, defaults)).toEqual({
    words: "Automation failed",
    silent: false,
    urgency: "low",
  });
  expect(display(automation, false, false, true, defaults)).toBeUndefined();
  expect(
    display(automation, false, false, false, { ...defaults, automation: "off" }),
  ).toBeUndefined();
  expect(automationLines("Nightly", "Automation failed", "Test machine")).toEqual({
    title: "Nightly",
    body: "Automation failed · Test machine",
  });
});

test("a notice about guests says who can see what, as plain text", () => {
  const notice = {
    id: "n",
    guest: "g",
    cause: "guest-link",
    title: "A guest link was made for <b>Kim</b>",
    text: "For a day, for “Kite”",
    request: null,
    at: 0,
  };
  expect(guestLines(notice, "Test machine")).toEqual({
    title: "A guest link was made for <b>Kim</b>",
    body: "For a day, for “Kite” · Test machine",
  });
  expect(guestLines({ ...notice, text: undefined }, undefined).body).toBe("");
});

test("a change names two computers more, or says how many", () => {
  const notice = { id: "n", change: "mcp-1", cause: "mcp-shared", request: null, at: 0 };
  const body = (...machines: string[]) =>
    changeLines({ ...notice, title: "Shared" }, machines).body;
  expect(body("Attic")).toBe("Attic");
  expect(body("Attic", "Kiln", "Lamp")).toBe("Attic, Kiln, Lamp");
  expect(body("Attic", "Kiln", "Lamp", "Shelf")).toBe("Attic and 3 more");
});
