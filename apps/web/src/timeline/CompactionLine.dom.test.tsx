import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vite-plus/test";
import { agentWith, allCapabilities, openSession, startApp } from "../test/agents";
import { session, T0 } from "../test/sessions";
import { compactionItem } from "../test/timeline";
import { errorLimit, tokensChange } from "./CompactionLine";
import { TimelineEntry } from "./Items";
import { compactionStatuses, type Compaction } from "./model";

function draw(item: Compaction) {
  return render(<TimelineEntry item={item} header={false} now={T0} />);
}

const line = () => screen.getByRole("article");
const words = () => line().querySelector("[data-words]")!.textContent;
const tokens = () => line().querySelector("[data-tokens]")?.textContent ?? null;
const iconClass = (status: string) =>
  line().querySelector(`[data-status='${status}']`)!.closest("span")!.getAttribute("class");

describe("a compaction line", () => {
  test("says Compacting the conversation while it runs, with a spinner in the working colour", () => {
    draw(compactionItem(1, { status: "running", tokensBefore: null, tokensAfter: null }));
    expect(words()).toBe("Compacting the conversation");
    expect(tokens()).toBeNull();
    const icon = line().querySelector("[data-status='running']")!;
    expect(icon.getAttribute("class")).toContain("animate-spin");
    expect(icon.getAttribute("class")).toContain("text-working");
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("says Compacted the conversation when done, with a shrink icon in the muted colour and the tokens", () => {
    draw(compactionItem(1, { status: "done" }));
    expect(words()).toBe("Compacted the conversation");
    expect(tokens()).toBe("84,000 → 12,000 tokens");
    expect(iconClass("done")).toContain("text-muted");
    expect(screen.queryByRole("button")).toBeNull();
  });

  test.each([
    [null, 12_000],
    [84_000, null],
    [null, null],
  ])("leaves the tokens out when they are %s before and %s after", (before, after) => {
    draw(compactionItem(1, { status: "done", tokensBefore: before, tokensAfter: after }));
    expect(words()).toBe("Compacted the conversation");
    expect(tokens()).toBeNull();
  });

  test("says Compaction cancelled with a no-entry icon in the muted colour", () => {
    draw(compactionItem(1, { status: "cancelled" }));
    expect(words()).toBe("Compaction cancelled");
    expect(tokens()).toBeNull();
    expect(line().querySelector("[data-status='cancelled']")!.getAttribute("class")).toContain(
      "text-muted",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("adds automatically after the text of a compaction the agent did on its own", () => {
    const { rerender } = draw(compactionItem(1, { status: "done", automatic: true }));
    expect(words()).toBe("Compacted the conversation automatically");
    for (const [status, text] of [
      ["running", "Compacting the conversation automatically"],
      ["cancelled", "Compaction cancelled automatically"],
    ] as const) {
      rerender(
        <TimelineEntry
          item={compactionItem(1, { status, automatic: true })}
          header={false}
          now={T0}
        />,
      );
      expect(words()).toBe(text);
    }
  });

  test("is a disclosure button when failed, which opens to its error", async () => {
    const user = userEvent.setup();
    draw(compactionItem(1, { status: "failed", error: "The agent ran out of room." }));
    const button = screen.getByRole("button", { name: "Compaction failed" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(line().querySelector("[data-status='failed']")!.getAttribute("class")).toContain(
      "text-error",
    );
    expect(screen.queryByText("The agent ran out of room.")).toBeNull();
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("The agent ran out of room.")).toBeTruthy();
    expect(document.getElementById(button.getAttribute("aria-controls")!)!.hidden).toBe(false);
    await user.click(button);
    expect(screen.queryByText("The agent ran out of room.")).toBeNull();
  });

  test("draws the error as text with hidden characters made visible, cut to a limit", async () => {
    const user = userEvent.setup();
    draw(compactionItem(1, { status: "failed", error: `bad‮text ${"e".repeat(errorLimit)}` }));
    const button = screen.getByRole("button", { name: "Compaction failed" });
    await user.click(button);
    const error = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(error.querySelector("[data-hidden-character='U+202E']")).not.toBeNull();
    expect(error.textContent!.endsWith("…")).toBe(true);
    expect(error.textContent!.length).toBeLessThan(errorLimit + 20);
  });

  test("only a failed compaction is a button", () => {
    for (const status of compactionStatuses) {
      const { unmount } = draw(
        compactionItem(1, status === "failed" ? { status, error: "x" } : { status }),
      );
      expect(screen.queryAllByRole("button").length).toBe(status === "failed" ? 1 : 0);
      unmount();
    }
  });

  test("names a done compaction by its words and its tokens", () => {
    draw(compactionItem(1, { status: "done", automatic: true }));
    expect(line().textContent).toContain(
      "Compacted the conversation automatically, 84,000 → 12,000 tokens",
    );
    expect(tokensChange(compactionItem(1, { status: "running" }))).toBeNull();
  });
});

describe("compactions in the timeline", () => {
  const conversation = () => screen.getByRole("region", { name: "Conversation" });

  test("show at their place, follow a line closely, and announce nothing", async () => {
    const { source } = startApp({
      sessions: [session("a", { state: "done" })],
      agents: [agentWith("sample-ready", allCapabilities)],
    });
    source.write("a", { id: "u", kind: "user", text: "Hello", time: T0 });
    source.write("a", {
      id: "t",
      kind: "tool",
      time: T0,
      status: "done",
      duration: 1,
      tool: { kind: "command", command: "pnpm test", output: null, exitCode: 0 },
    });
    source.write("a", {
      id: "c",
      kind: "compaction",
      time: T0,
      status: "running",
      automatic: false,
      tokensBefore: null,
      tokensAfter: null,
    });
    await openSession();
    await waitFor(() =>
      expect(conversation().querySelector("[data-words]")?.textContent).toBe(
        "Compacting the conversation",
      ),
    );
    const entries = [...conversation().querySelectorAll<HTMLElement>("[data-seq]")];
    expect(entries).toHaveLength(3);
    expect(entries[2]!.className).toContain("-mt-");
    source.write("a", {
      id: "c",
      kind: "compaction",
      time: T0,
      status: "done",
      automatic: false,
      tokensBefore: 90_000,
      tokensAfter: 10_000,
    });
    await waitFor(() =>
      expect(within(conversation()).getByText("90,000 → 10,000 tokens")).toBeTruthy(),
    );
    await act(async () => {});
    for (const region of document.querySelectorAll("[aria-live]")) {
      expect(region.textContent).not.toMatch(/ompact/);
    }
  });
});
