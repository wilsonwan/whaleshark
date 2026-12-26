import { act, render, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { SourceProvider } from "./data";
import { createServerSource } from "./server-source";
import { fakeServer, connectedState } from "../test/server";
import { QuickReply, QuickReplies } from "./QuickReply";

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
