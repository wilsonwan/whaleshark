import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, test } from "vite-plus/test";
import { highlight } from "../markdown/highlight";
import { hunk } from "../sessions/sample-tools";
import { T0 } from "../test/sessions";
import { agentItem, toolItem, userItem } from "../test/timeline";
import { EditCards, type EditCall } from "../timeline/EditCards";
import { TimelineEntry } from "../timeline/Items";
import type { TimelineItem, Tool } from "../timeline/model";
import { codePointName, hiddenRanges } from "./Revealed";

beforeAll(async () => {
  await highlight("ts", "const ready = true;");
});

const characters = hiddenRanges.flatMap(([low, high]) =>
  Array.from({ length: high - low + 1 }, (_, index) => String.fromCharCode(low + index)),
);

const marks = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>("[data-hidden-character]")].map(
    (mark) => mark.dataset.hiddenCharacter,
  );

function draw(item: TimelineItem) {
  return render(<TimelineEntry item={item} header={false} now={T0} />);
}

const added = (path: string, text: string): Tool => ({
  kind: "edit",
  changes: [{ change: "modified", path, binary: false, hunks: [hunk(1, 1, [`+${text}`])] }],
});

async function openEdit(tool: Tool) {
  const view = render(<EditCards edits={[toolItem(1, tool) as EditCall]} />);
  await userEvent.click(screen.getByRole("button", { expanded: false }));
  return view;
}

function toolsWith(character: string): Record<string, Tool> {
  const text = `a${character}b`;
  return {
    command: { kind: "command", command: text, output: text, exitCode: 0 },
    read: { kind: "read", path: text, lines: null },
    search: { kind: "search", query: text, path: text, results: 1, output: text },
    fetch: { kind: "fetch", url: text, output: text },
    other: { kind: "other", name: text, summary: text, input: text, output: text },
    edit: added(text, text),
  };
}

describe("hidden characters", () => {
  test("the rule covers 21 characters, from U+061C to U+FEFF", () => {
    expect(characters.map(codePointName)).toEqual([
      "U+061C",
      "U+200B",
      "U+200C",
      "U+200D",
      "U+200E",
      "U+200F",
      "U+202A",
      "U+202B",
      "U+202C",
      "U+202D",
      "U+202E",
      "U+2060",
      "U+2061",
      "U+2062",
      "U+2063",
      "U+2064",
      "U+2066",
      "U+2067",
      "U+2068",
      "U+2069",
      "U+FEFF",
    ]);
  });

  test("every hidden character is drawn as its mark in every field the rule covers", async () => {
    const user = userEvent.setup();
    const every = draw(toolItem(1, toolsWith(characters.join("")).command!));
    await user.click(screen.getByRole("button"));
    expect(marks(every.container)).toEqual(
      Array.from({ length: 3 }, () => characters.map(codePointName)).flat(),
    );
    every.unmount();
    const character = String.fromCharCode(0x202e);
    const name = "U+202E";
    for (const [kind, tool] of Object.entries(toolsWith(character))) {
      const { unmount } = draw(toolItem(1, tool));
      const article = screen.getAllByRole("article")[0]!;
      const onLine = marks(article.querySelector("button, div")!).length;
      if (kind !== "edit" && kind !== "read") await user.click(screen.getByRole("button"));
      const counts: Record<string, number> = {
        command: 3,
        read: 1,
        search: 5,
        fetch: 3,
        other: 4,
        edit: 1,
      };
      expect([kind, marks(article)]).toEqual([kind, Array(counts[kind]).fill(name)]);
      expect(onLine).toBeGreaterThan(0);
      unmount();
    }
    const card = await openEdit(added(`a${character}b`, `a${character}b`));
    expect(marks(card.container)).toEqual([name, name]);
  });

  test("messages are drawn as they are", () => {
    const text = `שלום${characters.join("")}world`;
    for (const item of [
      userItem(1, text),
      agentItem(2, text),
      { id: "t", kind: "thinking", seq: 3, rev: 3, time: T0, text, streaming: false } as const,
    ]) {
      const { container, unmount } = draw(item);
      if (item.kind === "thinking")
        fireEvent.click(screen.getByRole("button", { name: "Reasoning summary" }));
      expect(marks(container)).toEqual([]);
      expect(container.textContent).toContain(text);
      unmount();
    }
  });

  test("copying the details gives the original text", async () => {
    const user = userEvent.setup();
    const command = `cat report${String.fromCharCode(0x202e)}gnp.js`;
    draw(
      toolItem(1, {
        kind: "command",
        command,
        output: `a${String.fromCharCode(0x200b)}b`,
        exitCode: 0,
      }),
    );
    await user.click(screen.getByRole("button"));
    const details = screen.getByRole("region", { name: "Details" });
    const selection = document.getSelection()!;
    selection.selectAllChildren(details);
    expect(selection.toString()).toBe(`${command}a${String.fromCharCode(0x200b)}b`);
    expect(marks(details)).toEqual(["U+202E", "U+200B"]);
  });

  test("a diff line keeps its highlighting around the mark", async () => {
    const text = `const a${String.fromCharCode(0x200b)} = "b";`;
    await openEdit(added("a.ts", text));
    await act(async () => {
      await highlight("ts", text);
    });
    expect(document.querySelector("[data-highlighted]")).toBeTruthy();
    const code = document.querySelector('[data-line="added"]')!.lastElementChild!;
    expect(code.textContent).toBe(text);
    expect(code.querySelector(".text-syn-str")?.textContent).toBe('"b"');
    expect(marks(code)).toEqual(["U+200B"]);
  });
});
