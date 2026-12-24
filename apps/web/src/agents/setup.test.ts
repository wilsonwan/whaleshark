import { expect, test } from "vite-plus/test";
import { noCapabilities, type Agent } from "../sessions";
import { sampleSetup } from "./mock";
import { append, explanation, offers, preview, stateWords, validLine } from "./setup";

const agent: Agent = {
  id: "new-agent",
  name: "New",
  state: "unknown",
  version: null,
  message: null,
  modes: null,
  capabilities: noCapabilities,
};
const { install, signIn } = sampleSetup;

test.each([
  ["ready", false, true],
  ["signed-out", false, true],
  ["outdated", true, false],
  ["missing", true, false],
  ["unknown", true, true],
] as const)("%s follows each combination of offers", (state, canInstall, canLogin) => {
  for (const setup of [
    undefined,
    { install, signIn },
    { install, signIn: null },
    { install: null, signIn },
    { install: null, signIn: null },
    { install: { ...install, command: null }, signIn: null },
  ]) {
    const actions = offers({ ...agent, state, setup });
    expect(actions.install ?? null).toEqual(canInstall ? (setup?.install ?? null) : null);
    expect(actions.signIn ?? null).toEqual(canLogin ? (setup?.signIn ?? null) : null);
  }
});

test("a ready agent whose sign-in is unknown is only installed", () => {
  expect(stateWords({ state: "ready" })).toBe("Ready");
  expect(stateWords({ state: "ready", signInUnknown: true })).toBe("Installed");
  expect(stateWords({ state: "signed-out" })).toBe("Signed out");
});

test("a signed-out agent explains itself only where no sign-in is offered", () => {
  const said = { ...agent, message: "You are not signed in." };
  const withSignIn = { ...said, setup: { install, signIn } };
  expect(explanation({ ...withSignIn, state: "signed-out" })).toBeNull();
  expect(explanation({ ...said, state: "signed-out" })).toBe(said.message);
  for (const state of ["ready", "outdated", "unknown"] as const)
    expect(explanation({ ...withSignIn, state })).toBe(said.message);
});

test("only safe providers are substituted, and only when requested", () => {
  const target = {
    ...agent,
    setup: { install, signIn: { ...signIn, provider: true, command: "login <provider>" } },
  };
  for (const provider of ["", "-flag", ".x", "_x", " x", "a b", "é", "a/", "a\n", "a".repeat(65)]) {
    expect(preview(target, "signIn", provider)?.params).toBeNull();
  }
  for (const provider of ["0", "Z.a_1-", "9".repeat(64)]) {
    expect(preview(target, "signIn", provider)).toMatchObject({
      command: "login " + provider,
      params: { agent: agent.id, action: "signIn", provider },
    });
  }
  expect(preview(target, "install", "p")?.params).toStrictEqual({
    agent: agent.id,
    action: "install",
  });
  expect(preview({ ...agent, setup: sampleSetup }, "signIn", "p")?.params).toStrictEqual({
    agent: agent.id,
    action: "signIn",
  });
});

test("commands are single lines of 1–500 code points before and after substitution", () => {
  for (const command of [
    "",
    "a".repeat(501),
    "a\rb",
    "a\nb",
    "a\u0085",
    "a\u2028",
    "a\u2029",
    "a\t",
  ]) {
    expect(
      preview(
        { ...agent, setup: { install: { ...install, command }, signIn: null } },
        "install",
        "",
      ),
    ).toBeNull();
  }
  for (const command of ["x", "😀".repeat(500)]) {
    expect(
      preview(
        { ...agent, setup: { install: { ...install, command }, signIn: null } },
        "install",
        "",
      )?.command,
    ).toBe(command);
  }
  const target = {
    ...agent,
    setup: {
      install: null,
      signIn: { ...signIn, provider: true, command: "😀".repeat(490) + "<provider>" },
    },
  };
  expect(preview(target, "signIn", "a".repeat(10))?.params).toBeTruthy();
  expect(preview(target, "signIn", "a".repeat(11))?.params).toBeNull();
});

test("documentation must be HTTPS and at most 300 code points", () => {
  const address = "https://example.org/";
  const max = address + "😀".repeat(300 - address.length);
  for (const docs of ["http://example.org", "https://", "oops", max + "a"]) {
    expect(
      offers({ ...agent, setup: { install: { ...install, docs }, signIn: null } }).install,
    ).toBeFalsy();
  }
  expect(
    offers({ ...agent, setup: { install: { ...install, docs: max }, signIn: null } }).install?.docs,
  ).toBe(max);
});

test("one input line of 1–4096 code points", () => {
  for (const line of [
    "",
    "😀".repeat(4097),
    ...["\r", "\n", "\u0085", "\u2028", "\u2029"].map((end) => "one" + end + "two"),
  ])
    expect(validLine(line)).toBe(false);
  expect(validLine(" ")).toBe(true);
  expect(validLine("😀".repeat(4096))).toBe(true);
});

test("the tail starts on a UTF-8 boundary and replaces only the unfinished line", () => {
  const full = "😀".repeat(65536);
  expect(append(full, { text: "" })).toBe(full);
  expect(append(full, { text: "x" })).toBe(full.slice(2) + "x");
  expect(append("x" + full, { text: "", replace: true })).toBe("");
  expect(append("one\n10%", { text: "20%", replace: true })).toBe("one\n20%");
  expect(append("one\n", { text: "two", replace: true })).toBe("one\ntwo");
});

test.each([
  ["claudecode", "Claude Code"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
  ["opencode", "OpenCode"],
  ["pi", "Pi"],
  ["other", "Other"],
])("%s has exactly the actions its offer supplies", (id, name) => {
  const named = { ...agent, name, id };
  expect(preview({ ...named, setup: sampleSetup }, "signIn", "")?.params).toEqual({
    agent: named.id,
    action: "signIn",
  });
  expect(preview({ ...named, setup: { install, signIn: null } }, "signIn", "p")).toBeNull();
  expect(preview({ ...named, setup: { install: null, signIn } }, "install", "")).toBeNull();
  expect(preview({ ...named, setup: sampleSetup }, "install", "")?.command).toBe(install.command);
});
