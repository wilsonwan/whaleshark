import { moving, type SourceMachine } from "../sessions";
import { sessionMoveFeature, type ComputerLinks } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { connectedState, liveSource, sessionEntity } from "../test/server";
import { project, session } from "../test/sessions";
import { idOf } from "../test/hub";
import { destination } from "./move";

const here = idOf(1);
const there = idOf(2);
const laptop = { ...project("one"), sharedKey: "folder:notes" };
const desk: SourceMachine = {
  id: "desk",
  serverId: there,
  name: "Desk",
  kind: "ssh",
  active: true,
  settings: null,
  archivedCount: null,
  connection: { source: "sample" },
};
const folders = ["two", "three"].map((id) => ({
  ...project(id),
  machine: desk.id,
  sharedKey: laptop.sharedKey,
}));
const base: ComputerLinks = { uses: false, takes: false, from: [], to: [], out: [], hub: here };
const from = {
  ...base,
  uses: true,
  to: [{ computer: there, name: "Desk", state: "open", key: "pair" }],
};
const to = {
  ...base,
  takes: true,
  from: [{ computer: here, name: "Here", key: "pair", lastAt: null }],
};
function check(a = from, b: ComputerLinks = to, machine = desk, projects = folders) {
  return destination(
    here,
    machine,
    laptop,
    projects,
    new Map([
      [here, a],
      [there, b],
    ]),
    false,
  );
}
test("both ends must agree on the same open link in this direction", () => {
  expect(check()).toEqual({ folders });
  expect(check({ ...from, uses: false }).action).toBe("link");
  expect(check(from, { ...to, takes: false }).action).toBe("link");
  expect(check(from, { ...to, from: [] }).action).toBe("link");
  expect(check(from, { ...to, from: [{ ...to.from[0]!, key: "other" }] }).action).toBe("link");
  expect(check({ ...from, to: [{ ...from.to[0]!, state: "unreachable" }] }).reason).toBe(
    "Link unavailable",
  );
  expect(check(from, { ...to, closed: "Busy" }).reason).toBe("Busy");
  expect(check(from, to, desk, []).action).toBe("folder");
  expect(
    check(
      from,
      to,
      desk,
      folders.map((p) => ({ ...p, apart: true })),
    ).action,
  ).toBe("folder");
});
test("an old destination cannot receive a session, and an old source gets no calls", async () => {
  const connection = {
    source: "server" as const,
    live: true,
    tooOld: false,
    state: connectedState(1),
    machine: "desk",
  };
  expect(check(from, to, { ...desk, connection }).reason).toBe("Update Whaleshark");
  expect(check(from, to, { ...desk, connection: { ...connection, live: false } }).reason).toBe(
    "Not connected",
  );
  const { source, fake } = await liveSource();
  expect((await source.inspectMove("s")).ok).toBe(false);
  expect(fake.requests.some((r) => r.method === "sessions.inspectMove")).toBe(false);
  source.close?.();
});
test("move state arrives with the directory and control calls reach the server", async () => {
  const move = { step: "unknown", name: "Desk", computer: there };
  const { source, fake } = await liveSource({ entities: [sessionEntity("s", 1, { move })] });
  expect(source.getState()?.sessions[0]?.move).toEqual(move);
  fake.setState(connectedState(2, undefined, [sessionMoveFeature]));
  void source.inspectMove("s");
  void source.stopMove("s");
  void source.reclaimMove("s");
  expect(fake.requests.slice(-3).map((r) => [r.method, r.params])).toEqual(
    ["inspectMove", "stopMove", "reclaimMove"].map((name) => [
      "sessions." + name,
      { session: "s" },
    ]),
  );
  source.close?.();
});
test("the message box stays closed until a move is resolved", () => {
  const target = { name: "Desk", computer: there };
  for (const step of ["packing", "sending", "unpacking", "unknown"] as const)
    expect(moving(session("s", { move: { ...target, step, bytes: 0, total: 1 } }))).toBe(true);
  expect(
    moving(
      session("s", { move: { ...target, step: "failed", reason: "ticket", message: "Expired" } }),
    ),
  ).toBe(false);
  expect(moving(session("s", { move: { ...target, step: "done", session: "new" } }))).toBe(false);
});
test("without a remote, only folders with the same name are candidates", () => {
  const project = { ...laptop, sharedKey: undefined };
  const folder = { ...project, machine: desk.id };
  const candidates = [folder, { ...folder, name: "other" }, ...folders];
  expect(destination(here, desk, project, candidates, undefined, true).folders).toEqual([folder]);
});

test("a clone without a shared key matches the same repository over HTTPS", () => {
  const source = { ...laptop, sharedKey: undefined, address: "git@example.org:team/demo.git" };
  const clone = {
    ...project("other"),
    machine: desk.id,
    address: "https://example.org/team/demo",
    sharedKey: "example.org/team/demo",
  };
  const candidates = [clone, { ...clone, id: "apart", apart: true as const }];
  expect(destination(here, desk, source, candidates, undefined, true).folders).toEqual([clone]);
});

test("an SSH address and a local clone with the same name need an explicit choice", () => {
  const source = { ...laptop, sharedKey: undefined, address: "git@example.org:team/demo.git" };
  const local = { ...source, id: "local", machine: desk.id, address: undefined };
  const manual = destination(
    here,
    desk,
    source,
    [local, { ...local, id: "none", withoutFolder: true }],
    undefined,
    true,
    true,
  );
  expect(manual).toEqual({ folders: [local], manual: true, clone: source.address });
  expect(destination(here, desk, source, [local], undefined, true, false).clone).toBe(
    source.address,
  );
});
