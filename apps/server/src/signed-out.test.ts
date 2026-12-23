import { expect, test } from "vite-plus/test";
import { isOurOwn, saysSignedOut, signedOutError } from "./signed-out.ts";

test.each([
  ["Claude Code", "Not logged in · Please run /login"],
  ["Claude Code", "Failed to authenticate. API Error: 401 authentication_error"],
  ["Codex", "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header"],
  ["Antigravity", "You are not signed in. Sign in to continue."],
  [
    "Pi",
    "No API key found for the selected model.\n\nUse /login to log into a provider via OAuth or API key.",
  ],
  ["Pi", '401 {"type":"error","error":{"type":"authentication_error"}}'],
  ["Claude Code", "Invalid API key · Fix external API key"],
  ["OpenCode", "invalid x-api-key"],
  ["GitHub Copilot", "Authentication required"],
  ["Grok Build", "no auth method id provided: authentication required"],
])("%s says that no one is signed in: %s", (_, words) => {
  expect(saysSignedOut(words)).toBe(true);
});

test.each([
  "The model refused",
  "Rate limit reached. Sign up for a larger plan.",
  "The tool exited with status 401",
  "403 Forbidden",
  "The agent ended during its turn",
  "Could not read login.ts",
  "",
])("another failure is left alone: %s", (words) => {
  expect(saysSignedOut(words)).toBe(false);
});

test("our own words are told apart from the agent's", () => {
  expect(isOurOwn("You are not signed in to Pi.", "Pi")).toBe(true);
  expect(isOurOwn(signedOutError("Pi"), "Pi")).toBe(true);
  expect(isOurOwn("Not logged in", "Pi")).toBe(false);
});

test("our own sentence says which agent and what to do", () => {
  expect(signedOutError("Pi")).toBe(
    "You are not signed in to Pi. Sign in to Pi, then send the message again.",
  );
});
