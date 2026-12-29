import type { MissionNews } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { CardPlace } from "../missions";
import { agentItem, compactionItem, toolItem, turnEndItem, userItem } from "../test/timeline";
import { placeCards, type PlacedRow } from "./card-places";
import { conversationRows, type ConversationParts } from "./conversation-rows";
import { madeFiles } from "./made-files";
import type { ThreadsItem, TimelineItem, Tool, ToolStatus } from "./model";
import { openedPulls } from "./opened-pulls";
import { withFailures } from "./project-steps";
import type { Mode } from "./reader";
import { itemsOf } from "./work";

const modes = ["Minimal", "Balanced", "Full"] as const;
const turn = { model: null, effort: null };
const mention = (id: string) => ({ id, session: null, title: id });

type Make = (seq: number) => TimelineItem;
const asks: Make = (seq) => userItem(seq, "Ask", { turn, time: seq });
const steers: Make = (seq) => userItem(seq, "Also", { time: seq });
const says =
  (text: string): Make =>
  (seq) =>
    agentItem(seq, text, { time: seq });
const thinks: Make = (seq) =>
  ({ id: `i${seq}`, kind: "thinking", seq, rev: seq, time: seq, text: "Hm" }) as TimelineItem;
const calls =
  (tool: object, status: ToolStatus = "done"): Make =>
  (seq) =>
    toolItem(seq, tool as Tool, status, { time: seq });
const command = { kind: "command", command: "ls", output: "", exitCode: 0 };
const works = calls(command);
const uses = (name: string, status: ToolStatus = "failed", fields: object = {}) =>
  calls({ kind: "other", name, input: "{}", output: "No", ...fields }, status);
const starts = (status: ToolStatus) => uses("mcp__whaleshark__mission_start_session", status);
const edits = (status: ToolStatus, ...paths: string[]) =>
  calls({ kind: "edit", changes: paths.map((path) => ({ path, diff: "" })) }, status);
const ends =
  (outcome: "stopped" | "failed" = "stopped"): Make =>
  (seq) =>
    turnEndItem(seq, outcome, { time: seq });
const about =
  (act: string, ...ids: string[]): Make =>
  (seq) =>
    ({
      id: `i${seq}`,
      kind: "threads",
      seq,
      rev: seq,
      time: seq,
      act,
      threads: ids.map(mention),
    }) as ThreadsItem;
const reports =
  (ids: readonly string[], more: Partial<MissionNews> = {}): Make =>
  (seq) =>
    userItem(seq, "News", {
      turn,
      time: seq,
      automatic: "mission",
      news: { reported: 1, merged: 0, decided: 0, threads: ids.map(mention), ...more },
    });
const news = (...ids: string[]) => reports(ids);
const listOf = (makes: readonly Make[]) => makes.map((make, index) => make(index + 1));

const named = (notes: readonly { thread: { title: string } }[] = []) =>
  notes.map(({ thread }) => thread.title).join(", ");

function words(row: PlacedRow): string {
  switch (row.kind) {
    case "failures":
      return `failed: ${row.words}`;
    case "card":
      return "card";
    case "news":
      return `news ${named(row.notes)} (${row.rows.map(words).join(", ")})`;
    case "entry": {
      const { item, above, below } = row;
      if (item.kind === "threads")
        return `alone ${named(item.threads.map((thread) => ({ thread })))}`;
      const text = item.kind === "agent" || item.kind === "user" ? item.text : item.kind;
      return [above && `${named(above)} >`, text, below && `> ${named(below)}`]
        .filter(Boolean)
        .join(" ");
    }
    default:
      return row.kind;
  }
}

interface Look extends Partial<ConversationParts> {
  hasNewer?: boolean;
  cards?: readonly CardPlace[];
}
function rowsOf(
  items: readonly TimelineItem[],
  mode: Mode,
  { hasNewer = false, cards = [], active = false, steps = false, ...more }: Look = {},
) {
  const rows = placeCards(conversationRows({ items, mode, active, steps, ...more }), cards, {
    hasOlder: false,
    hasNewer,
    rested: active || hasNewer ? -1 : Infinity,
  });
  return steps ? rows : withFailures(rows, items, { active, hasNewer });
}
const show = (items: readonly TimelineItem[], mode: Mode = "Balanced", look?: Look) =>
  rowsOf(items, mode, look).map(words);
const told = (makes: readonly Make[], look?: Look) =>
  show(listOf(makes), "Balanced", look).filter((word) => word.startsWith("failed: "));

describe("the steps", () => {
  test("are left out in every mode, whatever became of them, and nothing else is", () => {
    const kinds = [
      command,
      { kind: "read", path: "a.ts" },
      { kind: "search", query: "a" },
      { kind: "fetch", url: "https://example.com" },
      { kind: "other", name: "look", input: "{}", output: "" },
    ];
    const statuses = ["running", "done", "failed", "declined", "cancelled"] as const;
    const items = listOf([
      asks,
      thinks,
      ...kinds.flatMap((tool) => statuses.map((status) => calls(tool, status))),
      edits("done", "a.ts"),
      (seq) => compactionItem(seq, { status: "done" }),
      uses("draw", "done", { app: "<p>" }),
      says("One."),
      ends(),
    ]);
    const kept = ["Ask", "compaction", "tool", "One.", "turn-end", "changes"];
    expect(show(items, "Balanced")).toEqual(kept);
    expect(show(items, "Full")).toEqual(kept);
    expect(show(items, "Minimal")).toEqual(["Ask", "compaction", "One.", "turn-end"]);
  });

  test("leave no trace in the row that came after them", () => {
    const compacts: Make = (seq) => compactionItem(seq, { status: "done" });
    const tight = (makes: Make[]) =>
      rowsOf(listOf(makes), "Balanced").flatMap((row) => (row.kind === "entry" ? [row.tight] : []));
    expect(tight([asks, works, compacts])).toEqual([false, false]);
    expect(tight([asks, compacts, works, thinks, compacts])).toEqual([false, false, true]);
    expect(tight([asks, compacts, works, ends(), works, compacts])).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  test("leave an opened pull request where it was", () => {
    const opens = calls({
      ...command,
      command: "gh pr create",
      output: "https://github.com/a/b/pull/1",
    });
    const items = listOf([asks, says("One."), works, opens, works, says("Two.")]);
    const pulls = openedPulls(items);
    for (const mode of modes)
      expect(show(items, mode, { pulls }).slice(-2), mode).toEqual(["pulls", "Two."]);
  });

  test("are not in news, which stays one line", () => {
    const items = listOf([news("A"), works, news("B"), thinks, works, says("One.")]);
    expect(show(items)).toEqual(["news A, B (News, News)", "One."]);
    expect(show(items, "Balanced", { steps: true })).toEqual([
      "news A, B (News, work, News, work)",
      "One.",
    ]);
    for (const mode of ["Minimal", "Full"] as const)
      expect(show(items, mode)).toEqual(["news A (News)", "news B (News)", "One."]);
  });

  test("do not move the lines about threads", () => {
    const items = listOf([
      asks,
      works,
      about("started", "A"),
      says("One."),
      works,
      about("sent", "B"),
      news("C"),
      works,
      says("Two."),
      works,
      about("sent", "D"),
      thinks,
      says("Three."),
      about("started", "E"),
      works,
    ]);
    const sentenceOf = (thread: string, mode: Mode, steps: boolean) => {
      const rows = rowsOf(items, mode, { steps });
      const isNamed = (notes: readonly { thread: { id: string } }[] = []) =>
        notes.some((note) => note.thread.id === thread);
      const at = rows.findIndex((row) =>
        row.kind === "news"
          ? isNamed(row.notes)
          : row.kind === "entry" && (isNamed(row.above) || isNamed(row.below)),
      );
      const row = rows[at]?.kind === "news" ? rows[at + 1] : rows[at];
      return row?.kind === "entry" && row.item.kind === "agent" ? row.item.text : "none";
    };
    for (const mode of modes)
      for (const thread of ["A", "B", "D", "E"])
        expect(sentenceOf(thread, mode, false), `${thread} in ${mode}`).toBe(
          sentenceOf(thread, mode, true),
        );
    expect(["A", "B", "D", "E"].map((thread) => sentenceOf(thread, "Balanced", false))).toEqual([
      "One.",
      "One.",
      "Three.",
      "Three.",
    ]);
  });

  test("do not move the cards", () => {
    const items = listOf([asks, says("One."), works, works, news("A"), works, says("Two."), works]);
    for (const at of items.map(({ seq }) => seq)) {
      const cards = [
        { key: "x", about: "request", thread: "x", isOpen: true, at: at + 0.5 },
      ] as CardPlace[];
      const before = (steps: boolean, mode: Mode) => {
        const all = show(items, mode, { cards, steps }).filter(
          (word) => !["work", "tool", "thinking"].includes(word),
        );
        return all[all.indexOf("card") - 1]?.replace(/ \(.*/, "");
      };
      for (const mode of modes)
        expect(before(false, mode), `${mode} at ${at}`).toBe(before(true, mode));
    }
  });
});

describe("what failed for good", () => {
  const table = [
    ["mission_start_session", "A thread could not be started."],
    ["mission_follow_up", "A message did not reach its thread."],
    ["mission_suggest", "Threads could not be suggested."],
    ["mission_ask", "A question for you could not be shown."],
    ["mission_decide", "A decision could not be written down."],
    ["mission_remember", "The memory of the project could not be changed."],
  ] as const;

  test.each(table)("%s has words, whatever stands before the name", (name, sentence) => {
    for (const before of ["", "mcp__whaleshark__", "whalesharkea4f4526726fe428c105-"])
      expect(told([asks, uses(before + name)]), before).toEqual([`failed: ${sentence}`]);
    for (const other of [`x${name}`, `7${name}`, `é${name}`, `${name}s`, `${name}_2`])
      expect(told([asks, uses(other)]), other).toEqual([]);
  });

  test("an edit has words, and other failures have none", () => {
    expect(told([asks, edits("failed", "a.ts")])).toEqual(["failed: A file could not be changed."]);
    expect(told([asks, edits("failed")])).toEqual(["failed: A file could not be changed."]);
    expect(
      told([
        asks,
        calls({ ...command, exitCode: 1 }),
        calls(command, "failed"),
        calls({ kind: "search", query: "a" }, "failed"),
        uses("mission_resolve"),
        uses("mission_part"),
        uses("mission_reached"),
        starts("declined"),
        starts("cancelled"),
        starts("running"),
      ]),
    ).toEqual([]);
  });

  test("a later success of the same makes good the nearest one before it", () => {
    const lost = ["failed: A thread could not be started."];
    expect(told([asks, starts("failed"), says("Again."), starts("done")])).toEqual([]);
    expect(told([asks, starts("done"), starts("failed")])).toEqual(lost);
    expect(told([asks, starts("failed"), ends(), asks, starts("done")])).toEqual(lost);
    expect(told([asks, starts("failed"), uses("mission_ask", "done")])).toEqual(lost);
    expect(told([asks, starts("failed"), starts("declined")])).toEqual(lost);

    const items = listOf([asks, starts("failed"), starts("failed"), starts("done")]);
    const row = rowsOf(items, "Balanced").at(-1)!;
    expect(row.kind === "failures" && row.steps.flatMap(itemsOf)).toEqual([items[1]]);
  });

  test("an edit is made good for each file by itself", () => {
    const lost = ["failed: A file could not be changed."];
    expect(told([asks, edits("failed", "a", "b"), edits("done", "a")])).toEqual(lost);
    expect(told([asks, edits("failed", "a", "b"), edits("done", "a"), edits("done", "b")])).toEqual(
      [],
    );
    expect(told([asks, edits("failed", "a"), edits("failed", "a"), edits("done", "a")])).toEqual(
      lost,
    );
  });

  test("each sentence is told once, in the order in which it happened", () => {
    expect(
      told([asks, starts("failed"), edits("failed", "a"), starts("failed"), edits("failed", "b")]),
    ).toEqual(["failed: A thread could not be started. A file could not be changed."]);
  });

  test("is told only when the turn is over", () => {
    const lost = ["failed: A thread could not be started."];
    expect(told([asks, starts("failed"), says("One.")], { active: true })).toEqual([]);
    expect(told([asks, starts("failed"), steers, says("One.")], { active: true })).toEqual([]);
    expect(told([asks, starts("failed"), ends()], { active: true })).toEqual(lost);
    expect(told([asks, starts("failed"), asks], { active: true })).toEqual(lost);
    expect(told([asks, starts("failed"), says("One.")], { hasNewer: true })).toEqual([]);
    expect(told([asks, starts("failed"), asks], { hasNewer: true })).toEqual(lost);
    expect(told([asks, starts("failed"), steers, starts("done")])).toEqual([]);
  });

  test("is the last thing of its turn in every mode", () => {
    const items = listOf([
      asks,
      starts("failed"),
      edits("done", "a"),
      about("started", "A"),
      says("One."),
      ends("failed"),
      asks,
      says("Two."),
    ]);
    const cards = [
      { key: "x", about: "request", thread: "x", isOpen: true, at: 6.5 },
    ] as CardPlace[];
    const lost = "failed: A thread could not be started.";
    for (const mode of modes) {
      const shown = show(items, mode, { cards });
      expect(shown.slice(-3), mode).toEqual([lost, "Ask", "Two."]);
      expect(shown.indexOf("card"), mode).toBeLessThan(shown.indexOf(lost));
      expect(shown.indexOf("turn-end"), mode).toBeLessThan(shown.indexOf(lost));
    }
    expect(show(items, "Balanced", { cards }).slice(0, -2)).toEqual([
      "Ask",
      "One. > A",
      "turn-end",
      "changes",
      "card",
      lost,
    ]);
  });

  test("stands below the files of its turn in every mode", () => {
    const file = {
      thread: "A",
      session: "A",
      path: "a.md",
      change: "added",
      size: 1,
      mediaType: null,
    } as const;
    const turnWithFiles = [reports(["A"], { files: [file] }), starts("failed"), says("One.")];
    const cards = [
      { key: "x", about: "request", thread: "A", isOpen: true, at: 1.5 },
    ] as CardPlace[];
    const lost = "failed: A thread could not be started.";
    for (const makes of [turnWithFiles, [...turnWithFiles, asks]]) {
      const items = listOf(makes);
      const made = madeFiles(items, Infinity);
      for (const mode of modes)
        expect(show(items, mode, { cards, made }).slice(1, 5), mode).toEqual([
          "One.",
          "made",
          "card",
          lost,
        ]);
    }
  });

  test("stands after the last of the turns whose news is one line", () => {
    const items = listOf([
      news("A"),
      starts("failed"),
      news("B"),
      edits("failed", "a"),
      news("C"),
      says("One."),
      asks,
    ]);
    const lost = ["failed: A thread could not be started.", "failed: A file could not be changed."];
    expect(show(items)).toEqual(["news A, B, C (News, News, News)", "One.", ...lost, "Ask"]);
    expect(show(items, "Full")).toEqual([
      "news A (News)",
      lost[0],
      "news B (News)",
      lost[1],
      "news C (News)",
      "One.",
      "Ask",
    ]);
    expect(show(items.slice(0, 5), "Balanced", { hasNewer: true })).toEqual([
      "news A, B, C (News, News, News)",
    ]);
  });

  test("changes no mark and is the same object while it says the same", () => {
    const hour = 60 * 60 * 1000;
    const items = listOf([asks, starts("failed"), says("One."), asks, says("Two.")]).map(
      (item, index) => ({ ...item, time: 1 + index * hour }),
    );
    const moments = { earlier: [], hasOlder: false, seen: 3 };
    const marks = (steps: boolean) =>
      rowsOf(items, "Balanced", { moments, steps }).flatMap((row) =>
        row.kind === "entry" ? [[row.item.id, row.mark]] : [],
      );
    expect(marks(false)).toEqual(marks(true));

    const facts = { active: false, hasNewer: false };
    const rows = conversationRows({ items, mode: "Balanced", active: false, steps: false });
    const before = withFailures(rows, items, facts);
    const more = [...items, asks(9)];
    const after = withFailures(rows, more, facts, before);
    const line = ({ kind }: PlacedRow) => kind === "failures";
    expect(before.find(line)).toBeTruthy();
    expect(after.find(line)).toBe(before.find(line));
  });
});
