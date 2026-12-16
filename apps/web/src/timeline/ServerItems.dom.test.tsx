import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vite-plus/test";
import { itemExamples, timelineItemSchema } from "@whaleshark/protocol";
import { timelineItem } from "../sessions/server-items";
import { lockfileLines, addedFile } from "../sessions/sample-tools";
import { T0 } from "../test/sessions";
import { toolItem } from "../test/timeline";
import { EditCards, type EditCall } from "./EditCards";
import { TimelineEntry } from "./Items";
import type { Thinking, TimelineItem } from "./model";

function draw(item: TimelineItem) {
  return render(<TimelineEntry item={item} header={false} now={T0} />);
}

function thinking(fields: Partial<Thinking> = {}): Thinking {
  return {
    id: "t1",
    kind: "thinking",
    seq: 1,
    rev: 1,
    time: T0,
    text: "First I read **the loop**",
    streaming: false,
    ...fields,
  };
}

describe("thinking", () => {
  test('while it streams, the line says "Thinking" by a clock; after, "Reasoning summary" by a lightbulb', () => {
    const { rerender } = draw(thinking({ streaming: true }));
    const button = screen.getByRole("button", { name: "Thinking" });
    expect(button.textContent).toBe("Thinking");
    expect(button.querySelector('[data-status="running"]')).not.toBeNull();
    rerender(<TimelineEntry item={thinking({ rev: 2 })} header={false} now={T0} />);
    const done = screen.getByRole("button", { name: "Reasoning summary" });
    expect(done.textContent).toBe("Reasoning summary");
    expect(done.querySelector('[data-status="running"]')).toBeNull();
    expect(done.querySelector("svg.lucide-lightbulb")).not.toBeNull();
  });

  test("opens to show its text as Markdown, grows in place while open, and closes", async () => {
    const user = userEvent.setup();
    const { rerender } = draw(thinking({ streaming: true }));
    const button = screen.getByRole("button", { name: "Thinking" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("[data-thinking]")).toBeNull();
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const text = document.querySelector("[data-thinking]")!;
    expect(text.querySelector("strong")?.textContent).toBe("the loop");
    rerender(
      <TimelineEntry
        item={thinking({
          rev: 2,
          streaming: true,
          text: "First I read **the loop**, then the tests",
        })}
        header={false}
        now={T0}
      />,
    );
    expect(document.querySelector("[data-thinking]")!.textContent).toContain("then the tests");
    expect(screen.getByRole("button", { name: "Thinking" }).textContent).toBe("Thinking");
    await user.click(screen.getByRole("button", { name: "Thinking" }));
    expect(document.querySelector("[data-thinking]")).toBeNull();
  });

  test("finished thinking with no text is not a button, and says only that the agent thought", () => {
    draw(thinking({ text: "" }));
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("article").querySelector(".sr-only")!.textContent).toBe("Thought");
    expect(screen.getByRole("article").textContent).not.toContain("summary");
  });
});

describe("an item this app cannot show", () => {
  test("holds its place with one line that says it needs a newer app", () => {
    draw({ id: "x1", kind: "unknown", seq: 4, rev: 4, time: T0 });
    const entry = document.querySelector('[data-seq="4"]')!;
    expect(entry.textContent).toBe("This item needs a newer version of the app.");
    expect(entry.querySelector("svg.lucide-info")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("what the server cut to fit", () => {
  test('output whose start was dropped begins with "Earlier output not shown", once', async () => {
    const user = userEvent.setup();
    const long = Array.from({ length: 2100 }, (_, index) => `line ${index}`).join("\n");
    for (const output of ["the end", long]) {
      const { unmount } = draw(
        toolItem(1, {
          kind: "command",
          command: "make",
          output,
          outputTruncated: true,
          exitCode: 0,
        }),
      );
      await user.click(screen.getByRole("button"));
      const details = screen.getByRole("region", { name: "Details" });
      expect(within(details).getAllByText("Earlier output not shown")).toHaveLength(1);
      unmount();
    }
    draw(toolItem(2, { kind: "command", command: "make", output: "the end", exitCode: 0 }));
    await user.click(screen.getByRole("button"));
    expect(screen.queryByText("Earlier output not shown")).toBeNull();
  });

  test("a diff's closing note counts the lines the server dropped with those it does not show", async () => {
    const user = userEvent.setup();
    const short = { ...addedFile("a.txt", ["one", "two"]), linesOmitted: 1240 };
    const long = { ...addedFile("pnpm-lock.yaml", lockfileLines(2100)), linesOmitted: 1240 };
    render(
      <EditCards edits={[toolItem(1, { kind: "edit", changes: [short, long] }) as EditCall]} />,
    );
    expect(screen.getByText("Partial")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^a.txt/ }));
    expect(screen.getByText("1,240 lines not shown")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^pnpm-lock/ }));
    await user.click(screen.getByRole("button", { name: "Show 1,980 more lines" }));
    expect(screen.getByText("1,340 lines not shown")).toBeTruthy();
  });

  test.each([
    [3, "3 more changes not shown"],
    [1, "1 more change not shown"],
  ])("an edit with %i dropped changes says so on its line and its card", async (missing, note) => {
    const edit = toolItem(1, {
      kind: "edit",
      changes: [addedFile("a.txt", ["one"])],
      changesOmitted: missing,
    }) as EditCall;
    const { unmount } = render(<EditCards edits={[edit]} />);
    expect(screen.getByRole("article").lastElementChild!.textContent).toBe(note);
    unmount();
    draw(edit);
    await userEvent.click(screen.getByRole("button"));
    expect(screen.getByText(note)).toBeTruthy();
  });
});

describe("items from the server that were once unknown", () => {
  const items = itemExamples.map((item) => timelineItem(timelineItemSchema.parse(item)));

  test("a request item shows as a request line, not as unknown", () => {
    const request = items.find((item) => item.kind === "request" && item.outcome === "open")!;
    draw(request);
    expect(screen.queryByText("This item needs a newer version of the app.")).toBeNull();
    expect(screen.getByText("Waiting for you")).toBeTruthy();
  });

  test("a notice alone draws Markdown without an author", () => {
    draw(items.find((item) => item.kind === "notice")!);
    const note = screen.getByRole("note", { name: "Session notice" });
    expect(note.querySelector("strong")?.textContent).toBe("2 warnings");
    expect(screen.queryByRole("article")).toBeNull();
  });

  test("a notice marks hidden characters in a fence language and keeps the label text", () => {
    const lang = "test\u202elanguage";
    draw({ kind: "notice", id: "n", seq: 1, rev: 1, time: T0, text: "~~~" + lang + "\ncode\n~~~" });
    const note = screen.getByRole("note", { name: "Session notice" });
    expect(note.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
    expect(note.textContent).toContain(lang);
  });

  test("a full notice reveals hidden characters in prose, links and code", () => {
    const prefix = "Here\u202e [link\u200b](https://example.org) `x\u2060`\n\n```\n\ufeff";
    const text = prefix.padEnd(3996, "x") + "\n```";
    draw({ kind: "notice", id: "n", seq: 1, rev: 1, time: T0, text });
    const note = screen.getByRole("note", { name: "Session notice" });
    expect(note.querySelectorAll("[data-hidden-character]")).toHaveLength(4);
    expect(within(note).getByRole("link").getAttribute("rel")).toBe("noopener noreferrer");
    expect(note.querySelector("pre")?.textContent).toBe(text.slice(prefix.length - 1, -4));
  });

  test.each([
    ["secret", "open", "Waiting for you"],
    ["secret", "answered", "Provided"],
    ["secret", "declined", "Declined"],
    ["secret", "cancelled", "Cancelled"],
    ["question", "dismissed", "Dismissed"],
  ])("a %s line with outcome %s says %s", (kind, outcome, end) => {
    draw(
      items.find(
        (item) => item.kind === "request" && item.details.kind === kind && item.outcome === outcome,
      )!,
    );
    expect(screen.getByText(end)).toBeTruthy();
  });

  test("a declined tool shows as declined", () => {
    const tool = items.find((item) => item.kind === "tool" && item.status === "declined")!;
    draw(tool);
    expect(screen.queryByText("This item needs a newer version of the app.")).toBeNull();
    expect(document.querySelector('[data-status="declined"]')).not.toBeNull();
  });
});
