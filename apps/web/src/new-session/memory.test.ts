import { expect, test } from "vite-plus/test";
import { project } from "../test/sessions";
import { ownAgent, ownMode, type KeptChoices } from "./kept-choices";
import { pickedIn } from "./memory";

const opus = { agent: "claudecode", model: "opus", thinkingLevel: null, fast: false };
const own = { ...project("p1"), startAgent: opus, startMode: "ask" };
const plain = project("p2");
const model = { agent: "codex", model: "luna", level: null };
const picked = (of?: typeof own): KeptChoices => {
  const [agent, mode] = [ownAgent(of), ownMode(of)];
  return {
    model: { pick: model, over: "", ...(agent && { own: agent }) },
    mode: { pick: "auto", over: "", ...(mode && { own: mode }) },
  };
};
const nothing = { model: undefined, mode: undefined };
const both = { model, mode: "auto" };

test("a choice from before gives way to what a project has of its own", () => {
  const memory = { kept: picked(), carried: {}, prepared: {} };
  expect(pickedIn(memory, plain)).toEqual(both);
  expect(pickedIn(memory)).toEqual(both);
  expect(pickedIn(memory, own)).toEqual(nothing);
});

test("a choice made in a project with its own start counts only there, until that start changes", () => {
  const memory = { kept: picked(own), carried: {}, prepared: {} };
  expect(pickedIn(memory, own)).toEqual(both);
  expect(pickedIn(memory, plain)).toEqual(nothing);
  expect(pickedIn(memory, { ...own, startAgent: { ...opus, model: null } })).toEqual({
    model: undefined,
    mode: "auto",
  });
  expect(pickedIn(memory, { ...own, startMode: "accept-edits" })).toEqual({
    model,
    mode: undefined,
  });
});

test("what was chosen for the message being written counts in every project", () => {
  const prepared = { model: true, mode: true };
  expect(pickedIn({ kept: picked(), carried: {}, prepared }, own)).toEqual(both);
});
