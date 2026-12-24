import {
  accessCommitment,
  accessLifetimeMs,
  accessNumber,
  accessRandom,
  type AccessOpening,
  type AccessRequest,
  type ListedComputer,
} from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { ownKept } from "../saved-settings";
import { createAnswering, maxCards, maxExchanges } from "./answering";
import type { Link } from "./links";
import { listed, testLinks } from "./test-links";

const lathe = listed(1, "Lathe");
const kiln = listed(2, "Kiln");
const press = listed(3, "Press");

async function asking(name: string, computers: ListedComputer[]) {
  const opening: AccessOpening = {
    random: accessRandom(),
    key: accessRandom(),
    name,
    computers: computers.map(({ id, hostKeys }) => ({ id, hostKeys })),
  };
  const request: AccessRequest = {
    request: name.toLowerCase().padEnd(32, "0"),
    commitment: await accessCommitment(opening),
    computers: computers.map(({ id }) => id),
    expiresInMs: accessLifetimeMs,
  };
  return { opening, request };
}

function setup() {
  const net = testLinks();
  const agree = ({ value }: { value: string }) => ({ value });
  const letIn = vi.fn((): object | undefined => ({ state: "let-in", id: "0".repeat(32) }));
  const answers = { "access.agree": agree, "phones.letIn": letIn };
  const carrier = net.add(lathe, answers);
  let now = 0;
  const answering = createAnswering({ links: net.links, now: () => now, wait: async () => {} });
  const show = (requests: AccessRequest[], link: Link = carrier) => {
    link.requests = requests;
    net.change();
  };
  /** Shows a request as the server does: first closed, and opened once this app gave its value. */
  async function reveal({ request, opening }: Awaited<ReturnType<typeof asking>>, given = opening) {
    show([...carrier.requests, request]);
    const offered = () =>
      net.of("access.offer").map(({ params }) => params as { request: string; value: string });
    await vi.waitFor(() =>
      expect(offered().some((one) => one.request === request.request)).toBe(true),
    );
    const { value } = offered().find((one) => one.request === request.request)!;
    show(
      carrier.requests.map((one) =>
        one === request ? { ...one, opened: { value, opening: given } } : one,
      ),
    );
    return value;
  }
  const card = async (count = 1) => {
    await vi.waitFor(() => expect(answering.cards()).toHaveLength(count));
    return answering.cards().at(-1)!;
  };
  return {
    ...net,
    answers,
    letIn,
    carrier,
    answering,
    show,
    reveal,
    card,
    later: (ms: number) => (now += ms),
  };
}

test("shows the number both ends get, and lets the key in at each computer it is connected to", async () => {
  const { add, answers, reveal, card, answering, of } = setup();
  add(kiln, answers);
  const pixel = await asking("Pixel", [kiln, press]);
  const value = await reveal(pixel);
  const shown = await card();
  expect(shown).toMatchObject({
    name: "Pixel",
    number: await accessNumber(pixel.opening, value),
    computers: ["Kiln"],
    step: "asked",
  });
  expect(of("phones.letIn")).toEqual([]);
  await answering.answer(shown.id, true);
  const { key } = pixel.opening;
  expect(of("phones.letIn")).toEqual([
    { machine: "Kiln", method: "phones.letIn", params: { key, name: "Pixel", by: ownKept.app() } },
  ]);
  expect(of("access.answer").map(({ params }) => params)).toEqual([
    {
      request: pixel.request.request,
      letIn: true,
      done: [kiln.id],
      problems: [{ id: press.id, reason: "not-connected" }],
    },
  ]);
  expect(answering.cards()).toEqual([]);
});

test("saying no lets nobody in", async () => {
  const { reveal, card, answering, of } = setup();
  await reveal(await asking("Pixel", [lathe]));
  await answering.answer((await card()).id, false);
  expect(of("phones.letIn")).toEqual([]);
  expect(of("access.answer")).toMatchObject([{ params: { letIn: false, done: [] } }]);
  expect(answering.cards()).toEqual([]);
});

test("takes no part in a request for computers it is not connected to", async () => {
  const { show, asked, answering } = setup();
  show([(await asking("Pixel", [kiln])).request]);
  await Promise.resolve();
  expect(asked).toEqual([]);
  expect(answering.cards()).toEqual([]);
});

test("shows nothing when the opening is not what was committed to", async () => {
  const { reveal, answering, of } = setup();
  const pixel = await asking("Pixel", [lathe]);
  await reveal(pixel, { ...pixel.opening, key: accessRandom() });
  await vi.waitFor(() => expect(of("access.agree")).toHaveLength(1));
  const other = await asking("Bellows", [lathe]);
  await reveal(other);
  await vi.waitFor(() => expect(answering.cards().map(({ name }) => name)).toEqual(["Bellows"]));
});

test("shows nothing when the computer agreed on another value", async () => {
  const { add, reveal, answering, of } = setup();
  add(kiln, { "access.agree": () => ({ value: accessRandom() }) });
  const pixel = await asking("Pixel", [lathe, kiln]);
  await reveal(pixel);
  await vi.waitFor(() => expect(answering.cards()).toHaveLength(1));
  expect(answering.cards()[0]!.computers).toHaveLength(1);
  expect(of("access.agree")).toHaveLength(2);
});

test("answers by itself, with no card, where the host keys are not the computer's own", async () => {
  const { reveal, answering, of } = setup();
  const wrong = { ...lathe, hostKeys: [{ type: "ssh-ed25519", encoded: "OTHER" }] };
  await reveal(await asking("Pixel", [wrong]));
  await vi.waitFor(() =>
    expect(of("access.answer")).toMatchObject([
      { params: { letIn: false, done: [], problems: [{ id: lathe.id, reason: "other-key" }] } },
    ]),
  );
  expect(answering.cards()).toEqual([]);
  expect(of("phones.letIn")).toEqual([]);
});

test("says what a computer answered when it did not let the device in", async () => {
  const { reveal, card, answering, letIn, of, show } = setup();
  letIn.mockReturnValue({ state: "failed", message: "It already lets in 32 devices." });
  await reveal(await asking("Pixel", [lathe]));
  await answering.answer((await card()).id, true);
  expect(of("access.answer")).toMatchObject([
    { params: { letIn: true, done: [], problems: [{ id: lathe.id, reason: "failed" }] } },
  ]);
  show([]);
  expect(answering.cards()).toMatchObject([
    { step: "failed", problems: [{ name: "Lathe", message: "It already lets in 32 devices." }] },
  ]);
  answering.dismiss(answering.cards()[0]!.id);
  expect(answering.cards()).toEqual([]);
});

test("a card that lets a device in asks no second time when something else changes", async () => {
  const { reveal, card, answering, letIn, of } = setup();
  let resolve = (_: object) => {};
  letIn.mockReturnValue(new Promise<object>((done) => (resolve = done)));
  await reveal(await asking("Pixel", [lathe]));
  const { id } = await card();
  const answered = answering.answer(id, true);
  await reveal(await asking("Bellows", [lathe]));
  await card(2);
  expect(answering.cards().map(({ step }) => step)).toEqual(["letting-in", "asked"]);
  await answering.answer(id, true);
  expect(of("phones.letIn")).toHaveLength(1);
  resolve({ state: "let-in", id: "0".repeat(32) });
  await answered;
  expect(answering.cards().map(({ name }) => name)).toEqual(["Bellows"]);
});

test("a card goes with its request, and an answer after that does nothing", async () => {
  const { reveal, card, answering, show, of } = setup();
  await reveal(await asking("Pixel", [lathe]));
  const { id } = await card();
  show([]);
  expect(answering.cards()).toEqual([]);
  await answering.answer(id, true);
  expect(of("phones.letIn")).toEqual([]);
});

test("never shows more than a few cards, nor takes part in more than a few requests at a time", async () => {
  const { reveal, card, answering, of, show, later, carrier } = setup();
  for (let index = 0; index < maxExchanges; index++) {
    await reveal(await asking(`Device ${index}`, [lathe]));
    await card(Math.min(index + 1, maxCards));
  }
  show([...carrier.requests, (await asking("One more", [lathe])).request]);
  await Promise.resolve();
  expect(of("access.agree")).toHaveLength(maxExchanges);
  expect(answering.cards()).toHaveLength(maxCards);
  later(accessLifetimeMs + 1);
  show([...carrier.requests]);
  await vi.waitFor(() => expect(of("access.agree")).toHaveLength(maxExchanges + 1));
});
