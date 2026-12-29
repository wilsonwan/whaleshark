import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { createMockSource, type ItemDraft } from "../test/sessions";

beforeEach(useFastClock);

const idOf = (name: string) => name.padEnd(22, "_");
const pairing = { id: idOf("pairing"), name: "Pairing a phone" };

async function open(text: string, names?: { id: string; name: string }[], fields: object = {}) {
  const { sample, mission } = friends();
  const turn = { model: null, effort: null };
  const sent = { id: "sent", kind: "user", text, turn, time: Date.now(), ...fields };
  const chat = [
    { ...sent, ...(names && { names }) },
    {
      id: "answer",
      kind: "agent",
      author: "Sample agent",
      model: null,
      text: `[The installer](thread:${idOf("windows")})`,
      streaming: false,
      time: Date.now(),
    },
  ] as ItemDraft[];
  const source = createMockSource(
    { ...sample, timelines: { ...sample.timelines, chat } },
    { missions: [mission] },
  );
  renderApp({ source });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  const bubble = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '[data-conversation="chat"] [data-quote-body]',
    );
    expect(found).toBeTruthy();
    return found!;
  });
  return { bubble, source };
}

test("a name is a link without its sign, as it was written, and a press opens the thread", async () => {
  const { bubble } = await open("Ask @First phone, please", [{ ...pairing, name: "First phone" }]);
  const link = await within(bubble).findByRole("button", { name: "First phone" });
  expect(bubble.textContent).toBe("Ask First phone, please");
  expect(link.getAttribute("aria-description")).toContain("Pairing a phone");
  fireEvent.click(link);
  expect(currentView(getHistory())).toMatchObject({ kind: "mission", thread: pairing.id });
});

test("every name of a message is a link, also in a list and beside other marks", async () => {
  const windows = { id: idOf("windows"), name: "Windows installer" };
  const { bubble } = await open(
    "**Both**:\n- @Pairing a phone\n- @Windows installer’s icon\n\n@Pairing a phone again",
    [pairing, windows],
  );
  await waitFor(() => expect(within(bubble).getAllByRole("button")).toHaveLength(3));
  expect(
    within(bubble)
      .getAllByRole("button")
      .map(({ textContent }) => textContent),
  ).toEqual(["Pairing a phone", "Windows installer", "Pairing a phone"]);
  expect(bubble.querySelector("strong")?.textContent).toBe("Both");
  expect(bubble.textContent).not.toContain("@");
});

test.each([
  { where: "in code", text: "Not `@Pairing a phone`" },
  { where: "in a block of code", text: "```\n@Pairing a phone\n```" },
  { where: "in a quote", text: "> @Pairing a phone" },
  { where: "in a link", text: "[a @Pairing a phone](https://example.com)" },
  { where: "in a longer word", text: "me@Pairing a phone" },
])("a name $where stays as it is", async ({ text }) => {
  const { bubble } = await open(`${text}\n\n@Pairing a phone`, [pairing]);
  const links = await within(bubble).findAllByRole("button", { name: "Pairing a phone" });
  expect(links).toHaveLength(1);
  expect(bubble.textContent).toContain("@Pairing a phone");
});

test("the name of a thread that the project does not have stands there plain", async () => {
  const { bubble } = await open("Ask @Lost one", [{ id: idOf("lost"), name: "Lost one" }]);
  await screen.findByRole("button", { name: "The installer" });
  expect(bubble.textContent).toBe("Ask @Lost one");
  expect(within(bubble).queryByRole("button")).toBeNull();
});

test("without names from the server the text is plain", async () => {
  const { bubble } = await open("Ask @Pairing a phone");
  await screen.findByRole("button", { name: "The installer" });
  expect(bubble.textContent).toBe("Ask @Pairing a phone");
  expect(within(bubble).queryByRole("button")).toBeNull();
});

test("a copy has the text as it was written", async () => {
  const text = "Ask @Pairing a phone";
  const { bubble } = await open(text, [pairing]);
  const write = vi.fn(async () => {});
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: write },
  });
  onTestFinished(() => {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  });
  fireEvent.click(within(bubble.closest("article")!).getByRole("button", { name: "Copy message" }));
  expect(write).toHaveBeenCalledWith(text);
});
