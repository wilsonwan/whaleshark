import { act, render, screen } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { SourceProvider } from "./data";
import { createServerSource } from "./server-source";
import { fakeServer, connectedState } from "../test/server";
import type { ThreadLinkProps } from "../markdown";
import { QuickReply, QuickReplies } from "./QuickReply";
import { ThreadLinks } from "./thread-links";

test("a quick reply streams by message and session, and is announced only on completion", () => {
  const fake = fakeServer();
  const source = createServerSource(fake.server);
  fake.setState(connectedState(1, undefined, ["quick-replies"]));
  const { container } = render(
    <SourceProvider source={source}>
      <QuickReplies session="s">
        <QuickReply message="m" fallback="Waiting" />
      </QuickReplies>
    </SourceProvider>,
  );
  const change = (text: string, complete = false, session = "s", message = "m") =>
    act(() =>
      fake.emit({
        kind: "event",
        connection: 1,
        name: "quickReplies.changed",
        data: { session, message, text, complete },
      }),
    );
  change("Elsewhere", false, "other");
  change("Another", false, "s", "another");
  expect(screen.getByText("Waiting")).toBeTruthy();
  change("Passed");
  const live = container.querySelector('[aria-live="polite"]');
  expect(live?.textContent).toBe("");
  const reply = screen.getByText("Quick reply").parentElement!;
  expect(reply.classList.contains("select-text")).toBe(true);
  expect(reply.textContent).toContain("Passed");
  change("Passed on.");
  change("Passed on.", true);
  expect(live?.textContent).toBe("Quick reply. Passed on.");
  expect(reply.textContent).toContain("Passed on.");
  change("", true);
  expect(screen.getByText("Waiting")).toBeTruthy();
  change("Removed while disconnected", true);
  act(() => fake.setState(connectedState(2, undefined, ["quick-replies"])));
  expect(screen.getByText("Waiting")).toBeTruthy();
});

describe("a quick reply that names threads", () => {
  const idOf = (name: string) => name.padEnd(22, "_");
  const to = (name: string, words: string, id = idOf(name)) => `[${words}](thread:${id})`;
  const threadWords = {
    Link: ({ id, children }: ThreadLinkProps) => <a href={`#${id}`}>{children}</a>,
    Entry: () => null,
  };

  function show(isChatOfProject = true) {
    const fake = fakeServer();
    const source = createServerSource(fake.server);
    fake.setState(connectedState(1, undefined, ["quick-replies"]));
    const { container } = render(
      <SourceProvider source={source}>
        <ThreadLinks.Provider value={isChatOfProject ? threadWords : undefined}>
          <QuickReplies session="s">
            <QuickReply message="m" />
          </QuickReplies>
        </ThreadLinks.Provider>
      </SourceProvider>,
    );
    const line = () => screen.getByText("Quick reply").parentElement!;
    return {
      line,
      links: () =>
        Array.from(line().querySelectorAll("a"), (link) => [
          link.textContent,
          link.getAttribute("href")!.slice(1),
        ]),
      heard: () => container.querySelector('[aria-live="polite"]')!.textContent,
      reply: (text: string, complete = true) =>
        act(() =>
          fake.emit({
            kind: "event",
            connection: 1,
            name: "quickReplies.changed",
            data: { session: "s", message: "m", text, complete },
          }),
        ),
    };
  }

  test.each([
    ["one link", `${to("prices", "Price list")} is done`, "Price list is done", ["prices"]],
    [
      "three links",
      `${to("prices", "Price list")}, ${to("form", "Order form")} and ${to("mail", "Mails")} work.`,
      "Price list, Order form and Mails work.",
      ["prices", "form", "mail"],
    ],
    [
      "brackets and a backslash in the names",
      String.raw`See ${to("old", String.raw`Old \[one\] \\ two`)} and ${to("new", "New [one]")}`,
      String.raw`See Old [one] \ two and New [one]`,
      ["old", "new"],
    ],
    [
      "an id that is not valid",
      `${to("", "Price list", "short")} is done`,
      "Price list is done",
      [],
    ],
    ["an empty id", `${to("", "Price list", "")} is done`, "Price list is done", []],
  ])("shows and announces only the names with %s", (_what, text, words, names) => {
    const { line, links, heard, reply } = show();
    reply(text, false);
    reply(text);
    expect(line().textContent).toBe(`Quick reply · ${words}`);
    expect(links().map(([, id]) => id)).toEqual(names.map(idOf));
    for (const [name] of links()) expect(words).toContain(name);
    expect(heard()).toBe(`Quick reply. ${words}`);
  });

  test("never shows an address while it arrives letter by letter", () => {
    const { line, links, reply } = show();
    const names = [
      ["prices", String.raw`Old \] list`, "Old ] list"],
      ["form", "Order [form]", "Order [form]"],
    ] as const;
    const whole = names.map(([name, words]) => `See ${to(name, words)}.`).join("\n");
    for (let end = 1; end <= whole.length; end++) {
      reply(whole.slice(0, end), false);
      expect(line().textContent).not.toMatch(/thread:|\]\(t|prices|form_/);
    }
    expect(line().textContent).toBe("Quick reply · See Old ] list.\nSee Order [form].");
    expect(links()).toEqual(names.map(([name, , words]) => [words, idOf(name)]));
    reply("Done: [Price list](thr", false);
    expect(line().textContent).toBe("Quick reply · Done: Price list");
    expect(links()).toEqual([]);
  });

  test("ends in half a link when the reply does, and announces only the name", () => {
    const { line, links, heard, reply } = show();
    const text = "See [Price list](thread:prices";
    reply(text, false);
    reply(text);
    expect(line().textContent).toBe("Quick reply · See Price list");
    expect(links()).toEqual([]);
    expect(heard()).toBe("Quick reply. See Price list");
  });

  test.each([
    "**Bold** and [a page](https://example.com/thread:a) stay,\n  as [x] (thread:a) does",
    "The list](thr",
    "Look at [a page](https://exam",
    "Look at [a page](",
  ])("leaves %j as it was written", (text) => {
    const { line, reply } = show();
    reply(text, false);
    expect(line().textContent).toBe(`Quick reply · ${text}`);
    expect(line().querySelector("a, strong")).toBeNull();
  });

  test("keeps the end of a complete reply that is no address of a thread", () => {
    const { line, reply } = show();
    reply("It is rows[i](t");
    expect(line().textContent).toBe("Quick reply · It is rows[i](t");
  });

  test("has only names outside of the chat of a project", () => {
    const { line, links, reply } = show(false);
    reply(`${to("prices", "Price list")} is done`);
    expect(line().textContent).toBe("Quick reply · Price list is done");
    expect(links()).toEqual([]);
  });
});
