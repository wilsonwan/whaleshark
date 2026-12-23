import {
  accessLifetimeMs,
  accessNumberExamples,
  accessRandom,
  maxAccessRequests,
} from "@whaleshark/protocol";
import { beforeEach, expect, test } from "vite-plus/test";
import { TestPeer } from "../phones/test-phones.ts";
import { TestClock } from "../test-sessions.ts";
import { AccessRequests } from "./access.ts";

const { opening, value, commitment } = accessNumberExamples[0]!;
const kiln = opening.computers[0]!.id;

let clock: TestClock;
let access: AccessRequests;
let asking: TestPeer;
let other: TestPeer;

const ask = (peer = asking) => access.ask({ commitment, computers: [kiln] }, peer).request;
const follow = (peer: TestPeer) =>
  access.subscribe({
    transfers: peer.transfers,
    sendEvent: peer.sendEvent,
    subscribe: () => {},
  }).requests;
const last = (peer: TestPeer) => peer.events.at(-1);

beforeEach(() => {
  clock = new TestClock();
  access = new AccessRequests(clock);
  asking = new TestPeer();
  other = new TestPeer();
});

test("a request goes to the other connections, and the answer back to the one that asked", () => {
  expect(follow(other)).toEqual([]);
  expect(follow(asking)).toEqual([]);
  const request = ask();
  const waiting = { request, commitment, computers: [kiln], expiresInMs: accessLifetimeMs };
  expect(last(other)).toEqual({ name: "access.changed", data: { requests: [waiting] } });
  expect(last(asking)).toEqual({ name: "access.changed", data: { requests: [] } });

  access.offer({ request, value }, other);
  expect(last(asking)).toEqual({ name: "access.offered", data: { request, value } });
  access.open({ request, value, opening }, asking);
  expect(last(other)?.data).toEqual({ requests: [{ ...waiting, opened: { value, opening } }] });

  const outcome = { letIn: true, done: [kiln], problems: [] };
  access.answer({ request, ...outcome }, other);
  expect(asking.events).toContainEqual({ name: "access.ended", data: { request, ...outcome } });
  expect(last(other)?.data).toEqual({ requests: [] });
  expect(clock.pending).toBe(0);
});

test("a device that connects later still gets the request", () => {
  const request = ask();
  access.open({ request, value, opening }, asking);
  clock.advance(1000);
  expect(follow(other)).toEqual([
    {
      request,
      commitment,
      computers: [kiln],
      expiresInMs: accessLifetimeMs - 1000,
      opened: { value, opening },
    },
  ]);
});

test("nobody answers for itself, before the number, or twice", () => {
  const request = ask();
  const outcome = { request, letIn: true, done: [kiln], problems: [] };
  expect(() => access.answer(outcome, asking)).toThrow(/over/);
  expect(() => access.offer({ request, value }, asking)).toThrow(/over/);
  expect(() => access.answer(outcome, other)).toThrow(/over/);
  expect(() => access.open({ request, value, opening }, other)).toThrow(/over/);
  access.open({ request, value, opening }, asking);
  expect(() => access.open({ request, value: commitment, opening }, asking)).toThrow(/over/);
  access.answer(outcome, other);
  expect(() => access.answer(outcome, other)).toThrow(/over/);
});

test("a request ends after five minutes", () => {
  follow(other);
  const request = ask();
  clock.advance(accessLifetimeMs - 1);
  expect(asking.events).toEqual([]);
  clock.advance(1);
  expect(asking.events).toEqual([
    { name: "access.ended", data: { request, done: [], problems: [] } },
  ]);
  expect(last(other)?.data).toEqual({ requests: [] });
});

test("a request ends with its connection, its cancel and the next request", () => {
  follow(other);
  ask();
  access.disconnected(asking.transfers);
  expect(last(other)?.data).toEqual({ requests: [] });
  access.cancel({ request: ask() }, asking);
  expect(last(other)?.data).toEqual({ requests: [] });
  ask();
  const second = ask();
  expect(last(other)?.data).toMatchObject({ requests: [{ request: second }] });
  access.cancel({ request: second }, other);
  expect(follow(other)).toHaveLength(1);
  access.stop();
  expect(clock.pending).toBe(0);
});

test("only a few requests wait at a server", () => {
  for (let count = 0; count < maxAccessRequests; count++) ask(new TestPeer());
  expect(() => ask()).toThrow(/Too many/);
  expect(follow(other)).toHaveLength(maxAccessRequests);
});

test("one request takes a limited number of values", () => {
  const request = ask();
  for (let count = 0; count < 32; count++) access.offer({ request, value }, other);
  expect(() => access.offer({ request, value }, other)).toThrow(/Too many/);
});

test("the first value for a commitment stands, until its time is over", () => {
  const [first, second] = [accessRandom(), accessRandom()];
  expect(access.agree({ commitment, value: first })).toEqual({ value: first });
  expect(access.agree({ commitment, value: second })).toEqual({ value: first });
  expect(access.agree({ commitment: value, value: second })).toEqual({ value: second });
  clock.advance(accessLifetimeMs);
  expect(access.agree({ commitment, value: second })).toEqual({ value: second });
});

test("a computer remembers a limited number of values", () => {
  const first = accessRandom();
  access.agree({ commitment, value: first });
  for (let count = 0; count < 32; count++)
    access.agree({ commitment: accessRandom(), value: accessRandom() });
  const next = accessRandom();
  expect(access.agree({ commitment, value: next })).toEqual({ value: next });
});
