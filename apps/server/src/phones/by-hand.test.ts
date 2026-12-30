import { androidAppName, encodeMessage, preamble, type PhoneList } from "@whaleshark/protocol";
import { beforeEach, expect, test } from "vite-plus/test";
import type { Handlers } from "../methods.ts";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { clientHello } from "../test-support.ts";
import { phoneKey } from "./test-phones.ts";

let handlers: Handlers;
let desktop: ReturnType<typeof connect>;

function connect(name = androidAppName) {
  const peer = setupConnection({ handlers });
  const hello = { ...clientHello(), app: { name, version: "1.0.0" } };
  peer.connection.receive(Buffer.concat([preamble, encodeMessage(hello)]));
  let last = 0;
  const call = (method: string, params: unknown = {}) => {
    const id = ++last;
    peer.request(id, method, params);
    const reply = peer.sent.find((message) => message.type === "reply" && message.id === id);
    if (reply?.type !== "reply" || reply.error) throw new Error(`${method} failed`);
    return reply.result;
  };
  return { ...peer, call };
}

const told = () =>
  desktop.sent.flatMap((message) =>
    message.type === "event" && message.name === "phones.changed"
      ? [(message.data as PhoneList).byHand]
      : [],
  );

beforeEach(() => {
  handlers = setupHandlers();
  desktop = connect("whaleshark-desktop");
});

test("a phone that was let in by hand shows while it is connected", () => {
  expect(desktop.call("phones.subscribe")).toEqual({ phones: [], byHand: [], currentId: null });
  const phone = connect();
  phone.call("phones.introduce", { name: "Pixel\n11", key: phoneKey(2) });
  phone.connection.closed();
  expect(told()).toEqual([
    [{ id: 1, name: "Phone" }],
    [{ id: 1, name: "Pixel 11", key: phoneKey(2) }],
    [],
  ]);
});

test("a phone that was connected before is in the first list", () => {
  connect().call("phones.introduce", { name: "Pixel 11" });
  expect(desktop.call("phones.subscribe")).toEqual({
    phones: [],
    currentId: null,
    byHand: [{ id: 1, name: "Pixel 11" }],
  });
});

test("an introduction with a phone's hub description still names a manual connection", () => {
  const phone = connect();
  phone.call("phones.introduce", { name: "Folding phone", device: "phone", key: phoneKey(3) });
  expect(desktop.call("phones.subscribe")).toEqual({
    phones: [],
    currentId: null,
    byHand: [{ id: 1, name: "Folding phone", key: phoneKey(3) }],
  });
});

test("an app that is not a phone's does not show, also when it says a name", () => {
  desktop.call("phones.introduce", { name: "Pixel 11", key: phoneKey(2) });
  expect(desktop.call("phones.subscribe")).toEqual({ phones: [], byHand: [], currentId: null });
});

test("a remote computer added by hand is visible only for its connection", () => {
  desktop.call("phones.subscribe");
  const remote = connect("whaleshark-desktop");
  remote.call("phones.introduce", { name: "Desk", device: "computer" });
  expect(told().at(-1)).toEqual([{ id: 1, name: "Desk", device: "computer" }]);
  expect(remote.call("phones.subscribe")).toMatchObject({ currentId: null });
  remote.connection.closed();
  expect(told().at(-1)).toEqual([]);
});

test("a phone that comes back before its lost connection ended shows once", () => {
  const [lost, back] = [connect(), connect()];
  for (const phone of [lost, back])
    phone.call("phones.introduce", { name: "Pixel 11", key: phoneKey(2) });
  expect(desktop.call("phones.subscribe")).toMatchObject({ byHand: [{ name: "Pixel 11" }] });
  lost.connection.closed();
  expect(told().at(-1)).toEqual([{ id: 2, name: "Pixel 11", key: phoneKey(2) }]);
});

test("phones of one name without a key show apart", () => {
  for (const phone of [connect(), connect()]) phone.call("phones.introduce", { name: "Pixel 11" });
  expect(desktop.call("phones.subscribe")).toMatchObject({
    byHand: [
      { id: 1, name: "Pixel 11" },
      { id: 2, name: "Pixel 11" },
    ],
  });
});
