import { screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { openSession, startApp } from "../test/agents";
import { type ItemDraft, session, T0 } from "../test/sessions";

const words = "Make the **heading** blue";

async function show(forwarded: object) {
  const message = {
    kind: "user",
    id: "passed",
    time: T0,
    from: { session: "b" },
    text: words,
    forwarded,
    attachments: [{ id: "f", kind: "file", name: "plan.txt", size: 3, mediaType: null }],
  } as ItemDraft;
  const app = startApp({
    sessions: [session("a"), session("b")],
    timelines: { a: [message] },
  });
  await openSession();
  return { ...app, article: await screen.findByRole("article", { name: "You" }) };
}

test("words that were passed on look like a message of the person", async () => {
  const { article } = await show({});
  expect(within(article).getByText("heading").tagName).toBe("STRONG");
  expect(within(article).getByText(/plan\.txt/)).toBeTruthy();
  expect(within(article).getByText("Passed on from the project chat")).toBeTruthy();
  expect(within(article).queryByRole("button", { name: "The coordinator added" })).toBeNull();
  expect(within(article).queryByText("From")).toBeNull();
});

test("a note of the coordinator opens in place, also with the keyboard", async () => {
  const { article, user } = await show({ note: "It is in **shop.css**." });
  const button = within(article).getByRole("button", { name: "The coordinator added" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(within(article).queryByText("It is in **shop.css**.")).toBeNull();
  button.focus();
  await user.keyboard("{Enter}");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(button.getAttribute("aria-controls")!)!.textContent).toBe(
    "It is in **shop.css**.",
  );
  await user.click(button);
  expect(within(article).queryByText("It is in **shop.css**.")).toBeNull();
});

test("news and words of another session name a thread by its title alone", async () => {
  const link = String.raw`[Order \[form\]](thread:766izfh9qBxFkaLASMFc1w)`;
  const { user } = startApp({
    sessions: [session("a"), session("b")],
    timelines: {
      a: [
        {
          kind: "user",
          id: "news",
          time: T0,
          text: `The thread ${link} (session s1) ended its turn.`,
          news: { reported: 1, merged: 0, decided: 0 },
        },
        { kind: "user", id: "sent", time: T0, text: `As in ${link}`, from: { session: "b" } },
      ],
    },
  });
  await openSession();
  await user.click(await screen.findByRole("button", { name: "1 session reported" }));
  expect(
    await screen.findByText("The thread Order [form] (session s1) ended its turn."),
  ).toBeTruthy();
  expect(screen.getByText("As in Order [form]")).toBeTruthy();
});
