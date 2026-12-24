import { expect, test } from "vite-plus/test";
import { noCapabilities, type Agent } from "../sessions";
import { sampleSetup } from "./mock";
import { explanation, offers, preview } from "./setup";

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
  ["outdated", true, false],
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

test("an agent has exactly the actions its offer supplies", () => {
  expect(preview({ ...agent, setup: sampleSetup }, "signIn", "")?.params).toEqual({
    agent: agent.id,
    action: "signIn",
  });
  expect(preview({ ...agent, setup: { install, signIn: null } }, "signIn", "p")).toBeNull();
  expect(preview({ ...agent, setup: { install: null, signIn } }, "install", "")).toBeNull();
  expect(preview({ ...agent, setup: sampleSetup }, "install", "")?.command).toBe(install.command);
});
