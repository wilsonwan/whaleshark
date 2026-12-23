import {
  accessCommitment,
  accessLifetimeMs,
  accessRandom,
  otherComputersFeature,
  type AccessRequest,
  type ListedComputer,
} from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { DesktopServer, ServerEventMessage } from "../desktop";
import type { MachineSummary } from "../machines";
import { connectedState, sshSummary } from "../test/machines";
import { result } from "../test/server";
import { createAnswering } from "./answering";
import { createLinks } from "./links";
import { listed } from "./test-links";

const kiln = listed(2, "Kiln");
const copy: ListedComputer = { ...kiln, name: "Copy" };

let stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** Connections whose servers describe a computer, held by the app under the ids given. */
function connections() {
  let rows: MachineSummary[] = [];
  const watching = new Set<() => void>();
  const links = createLinks({
    machines: () => rows,
    onMachines(listener) {
      watching.add(listener);
      return () => void watching.delete(listener);
    },
  });
  const answering = createAnswering({ links, wait: async () => {} });
  stops.push(links.close, () => answering.close());
  const asked: { machine: string; method: string; params: { value: string } }[] = [];

  function hold(ids: Record<string, string | undefined>) {
    rows = Object.entries(ids).map(([id, serverId]) => sshSummary(id, id, undefined, { serverId }));
    for (const listener of watching) listener();
  }

  function connect(machine: string, computer: ListedComputer, requests: AccessRequest[] = []) {
    const listeners = new Set<(event: ServerEventMessage) => void>();
    const answers: Record<string, (params: { value: string }) => object> = {
      "computers.subscribe": () => ({ computer }),
      "access.subscribe": () => ({ requests }),
      "access.agree": ({ value }) => ({ value }),
      "phones.letIn": () => ({ state: "let-in", id: "0".repeat(32) }),
    };
    const server = {
      getState: async () => connectedState(1, "1.0.0", [otherComputersFeature]),
      onStateChange: () => () => {},
      onEvent(listener: (event: ServerEventMessage) => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      request: async (method: string, params: { value: string }) => {
        asked.push({ machine, method, params });
        return result(answers[method]?.(params) ?? {});
      },
    } as unknown as DesktopServer;
    stops.push(links.follow(machine, server));
    return (next: AccessRequest[]) => {
      const data = { requests: next };
      for (const listener of listeners)
        listener({ kind: "event", connection: 1, name: "access.changed", data } as never);
    };
  }

  const computers = () => links.all().map(({ machine, computer }) => [machine, computer?.name]);
  const askedOf = (method: string) =>
    asked.filter((one) => one.method === method).map(({ machine }) => machine);
  const offered = () => asked.find(({ method }) => method === "access.offer")!.params.value;
  return { links, answering, hold, connect, computers, askedOf, offered };
}

async function askingFor(computer: ListedComputer, letter: string) {
  const opening = {
    random: accessRandom(),
    key: accessRandom(),
    name: "Pixel",
    computers: [{ id: computer.id, hostKeys: computer.hostKeys }],
  };
  const request: AccessRequest = {
    request: letter.repeat(32),
    commitment: await accessCommitment(opening),
    computers: [computer.id],
    expiresInMs: accessLifetimeMs,
  };
  return { opening, request };
}

test("a computer counts only under the id its connection has", async () => {
  const { hold, connect, computers, askedOf, answering, offered } = connections();
  hold({ other: undefined, right: kiln.id });
  const { opening, request } = await askingFor(kiln, "a");
  const show = connect("other", copy, [request]);
  connect("right", kiln);
  await vi.waitFor(() =>
    expect(computers()).toEqual([
      ["other", undefined],
      ["right", "Kiln"],
    ]),
  );
  await vi.waitFor(() => expect(askedOf("access.offer")).toEqual(["other"]));
  expect(askedOf("access.agree")).toEqual(["right"]);
  show([{ ...request, opened: { value: offered(), opening } }]);
  await vi.waitFor(() => expect(answering.cards()).toMatchObject([{ computers: ["Kiln"] }]));
  await answering.answer(request.commitment, true);
  expect(askedOf("phones.letIn")).toEqual(["right"]);
});

test("a computer that is not connected gets no card and no answer", async () => {
  const { hold, connect, computers, askedOf, answering, offered } = connections();
  const press = listed(3, "Press");
  hold({ other: undefined, right: kiln.id, press: press.id });
  const { opening, request } = await askingFor(kiln, "a");
  const later = await askingFor(press, "b");
  const show = connect("other", copy, [request]);
  connect("press", press);
  await vi.waitFor(() =>
    expect(computers()).toEqual([
      ["other", undefined],
      ["press", "Press"],
    ]),
  );
  const opened = { ...request, opened: { value: accessRandom(), opening } };
  show([opened, later.request]);
  await vi.waitFor(() => expect(askedOf("access.offer")).toEqual(["other"]));
  expect(askedOf("access.agree")).toEqual(["press"]);
  const value = offered();
  show([opened, { ...later.request, opened: { value, opening: later.opening } }]);
  await vi.waitFor(() => expect(answering.cards()).toMatchObject([{ computers: ["Press"] }]));
  expect(askedOf("access.agree")).toEqual(["press"]);
  expect(askedOf("access.answer")).toEqual([]);
});

test("a computer counts once the app holds its connection under that id, and no longer than that", async () => {
  const { hold, connect, computers, askedOf, links } = connections();
  const changed = vi.fn();
  links.onChange(changed);
  hold({ one: undefined });
  const { request } = await askingFor(kiln, "a");
  connect("one", kiln, [request]);
  await vi.waitFor(() => expect(askedOf("access.subscribe")).toEqual(["one"]));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(computers()).toEqual([["one", undefined]]);
  hold({ one: kiln.id });
  expect(computers()).toEqual([["one", "Kiln"]]);
  await vi.waitFor(() => expect(askedOf("access.offer")).toEqual(["one"]));
  changed.mockClear();
  hold({ one: kiln.id });
  expect(changed).not.toHaveBeenCalled();
  hold({ one: listed(3, "Press").id });
  expect(computers()).toEqual([["one", undefined]]);
});

test("one computer that is reached in two ways counts in both", async () => {
  const { hold, connect, computers, askedOf } = connections();
  hold({ near: kiln.id, far: kiln.id });
  const { request } = await askingFor(kiln, "a");
  connect("near", kiln, [request]);
  connect("far", kiln, [request]);
  await vi.waitFor(() =>
    expect(computers()).toEqual([
      ["near", "Kiln"],
      ["far", "Kiln"],
    ]),
  );
  await vi.waitFor(() => expect(askedOf("access.offer").sort()).toEqual(["far", "near"]));
  expect(askedOf("access.agree")).toHaveLength(1);
});
