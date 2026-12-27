import { guestsFeature } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { memoryStorage, testComputer, type Computer } from "../test/hub";
import { flush } from "../test/server";
import { createGuestLinks, type Choices } from "./links";
import { withGuests } from "./test-guests";

const session = "5b1f0c9e-3a7d-4e52-8c16-9d0a2b4c6e8f";
const choices: Choices = { name: "Maren", scope: "new", lasts: "day" };

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

/** An app that is connected to the hub Shelf and to Desk, unless other computers are given. */
async function app(computers: Computer[], used: string | null = computers[0]!.id) {
  const links = createGuestLinks({
    hub: { choice: { state: () => ({ used }), subscribe: () => () => {} } as never },
    machines: () => computers.map((one) => one.summary()),
    onMachines: () => () => {},
  });
  for (const one of computers) links.follow(one.connection, one.server);
  await flush();
  return links;
}

const shelf = () => testComputer(1, "Shelf");
const desk = () => testComputer(2, "Desk");
const within = (computer: Computer) => `${computer.connection}/${session}`;

test("makes a link to a session of the hub, and follows who watches it", async () => {
  const hub = shelf();
  const guests = withGuests(hub);
  const links = await app([hub]);
  const answer = await links.make(within(hub), choices);
  expect(answer).toEqual({
    value: {
      hub: hub.id,
      id: guests.state().links[0]!.id,
      address: expect.stringContaining("#"),
      name: "Maren",
    },
  });
  expect(hub.of("guests.lend")).toEqual([]);
  expect(hub.of("guests.make")).toEqual([{ session, ...choices, suggest: false, files: false }]);
  expect(links.picture().watched.size).toBe(0);
  guests.tell({ links: guests.state().links.map((link) => ({ ...link, watching: 1 })) });
  expect([...links.picture().watched]).toEqual([within(hub)]);
  await links.takeBack(links.picture().guests[0]!);
  expect(links.picture().guests).toEqual([]);
});

test("lends a session of another computer first, and shows its guest once", async () => {
  const [hub, other] = [shelf(), desk()];
  withGuests(hub);
  const lender = withGuests(other, { isHub: false });
  const links = await app([hub, other]);
  await links.make(within(other), choices);
  const [loan] = lender.state().loans!;
  expect(hub.of("guests.make")).toMatchObject([
    { session, from: { computer: other.id, loan: loan!.id } },
  ]);
  lender.tell({ loans: [{ ...loan!, used: true, watching: 1 }] });
  expect(links.picture().guests).toMatchObject([
    { name: "Maren", session: within(other), computer: other.id },
  ]);

  hub.disconnect();
  expect(links.picture().guests).toMatchObject([{ id: loan!.id, watching: 1 }]);
  await links.takeBack(links.picture().guests[0]!);
  expect(other.of("guests.takeBack")).toEqual([{ loan: loan!.id }]);
});

test("gives up the loan when the hub makes no link of it", async () => {
  const [hub, other] = [shelf(), desk()];
  withGuests(hub);
  const lender = withGuests(other, { isHub: false });
  delete hub.answers["guests.make"];
  const links = await app([hub, other]);
  expect(await links.make(within(other), choices)).toEqual({ problem: "No guests.make" });
  await flush();
  expect(lender.state().loans).toEqual([]);
});

test("renews a link to a lent session with another loan that goes on from the first", async () => {
  const [hub, other] = [shelf(), desk()];
  const guests = withGuests(hub);
  withGuests(other, { isHub: false });
  const links = await app([hub, other]);
  await links.make(within(other), choices);
  const [before] = guests.state().links;
  const answer = await links.renew(links.picture().guests[0]!);
  expect(answer).toMatchObject({ value: { name: "Maren" } });
  expect(other.of("guests.lend")[1]).toEqual({
    session,
    ...choices,
    renews: before!.from!.loan,
  });
  expect(guests.state().links).toHaveLength(1);
  expect(guests.state().links[0]!.from!.loan).not.toBe(before!.from!.loan);
});

test("forgets what a computer told when its connection ends, and asks again on the next", async () => {
  const hub = shelf();
  const guests = withGuests(hub);
  guests.tell({ links: [guests.linkOf(session, "Maren")] });
  const links = await app([hub]);
  expect(links.picture().guests).toHaveLength(1);
  hub.disconnect();
  expect(links.picture().guests).toEqual([]);
  expect(await links.switchOn(true)).toEqual({
    problem: "It is not connected now. Connect to it, then try again.",
  });
  hub.connect([guestsFeature]);
  await flush();
  expect(links.picture().guests).toHaveLength(1);
});

test("tells a server without guest links apart, and never asks it", async () => {
  const old = shelf();
  const links = await app([old]);
  expect([...links.picture().old]).toEqual([old.id]);
  expect(links.picture().computers.size).toBe(0);
  expect(old.of("guests.subscribe")).toEqual([]);
});
