/**
 * The scripts the fake agent plays: fixed data, deterministic, so that the same message gives the
 * same items, in the same order, with the same content. The first word of the user's message
 * names the script; a message whose first word names none plays `default`.
 *
 * This module is shared by the fake agent's program and by the tests that check what it plays.
 * It holds no logic for any real agent.
 */

export const fakeAuthor = "Fake agent";
export const fakeModel = "scripted";

/** How the fake agent plays a script: what it reports, and how it waits. */
export interface Player {
  /** Reports one event to the adapter. */
  emit(event: Record<string, unknown>): Promise<void>;
  /** Waits. It throws when the turn is interrupted, unless the script ignores interrupts. */
  sleep(ms: number): Promise<void>;
  /** Throws when the turn is interrupted, unless the script ignores interrupts. */
  check(): void;
  /** Ends the program with an exit code, once what it reported has been written. */
  exit(code: number): Promise<never>;
  /** A key no other item of the session has. */
  key(): string;
  /** The reference the program was opened with, or undefined when it was opened with none. */
  reference: string | undefined;
}

export type Script = (player: Player) => Promise<void>;

/** The most output the fake keeps of a command, so that its own memory stays bounded too. */
const keptOutput = 2 * 1024 * 1024;

type Content = Record<string, unknown> & { kind: string };

/** An item the script added, whose whole content it keeps, as a real agent's adapter would. */
class Item {
  readonly key: string;
  content: Content;
  #player: Player;

  private constructor(player: Player, content: Content) {
    this.#player = player;
    this.key = player.key();
    this.content = content;
  }

  static async add(player: Player, content: Content): Promise<Item> {
    const item = new Item(player, content);
    await player.emit({ type: "item-added", key: item.key, content });
    return item;
  }

  /** Adds text to the end of the item's text, or of its tool's output. */
  async append(text: string): Promise<void> {
    if (this.content.kind === "tool") {
      const tool = this.content.tool as Record<string, unknown>;
      let output = ((tool.output as string | null) ?? "") + text;
      let truncated = tool.outputTruncated as boolean;
      if (output.length > keptOutput) {
        output = output.slice(output.length - keptOutput);
        truncated = true;
      }
      this.content = { ...this.content, tool: { ...tool, output, outputTruncated: truncated } };
    } else {
      this.content = { ...this.content, text: `${String(this.content.text)}${text}` };
    }
    await this.#player.emit({ type: "text-appended", key: this.key, text });
  }

  /** Changes fields of the item, and reports its whole new content. */
  async change(fields: Record<string, unknown>): Promise<void> {
    this.content = { ...this.content, ...fields };
    await this.#player.emit({ type: "item-changed", key: this.key, content: this.content });
  }

  /** Changes fields of the item's tool, and reports its whole new content. */
  async changeTool(
    fields: Record<string, unknown>,
    item: Record<string, unknown> = {},
  ): Promise<void> {
    const tool = this.content.tool as Record<string, unknown>;
    await this.change({ ...item, tool: { ...tool, ...fields } });
  }
}

function agent(text: string, streaming: boolean): Content {
  return { kind: "agent", author: fakeAuthor, model: fakeModel, text, streaming };
}

function running(tool: Record<string, unknown>): Content {
  return { kind: "tool", tool, status: "running", duration: null };
}

/** Streams text into an item, piece by piece. */
async function stream(player: Player, item: Item, pieces: readonly string[], ms: number) {
  for (const piece of pieces) {
    await player.sleep(ms);
    await item.append(piece);
  }
}

/** Text in pieces of about `size` characters, cut at spaces where it can be. */
function pieces(text: string, size: number): string[] {
  const result: string[] = [];
  for (let start = 0; start < text.length; start += size)
    result.push(text.slice(start, start + size));
  return result;
}

const done = { type: "turn-ended", outcome: "done" };

export const defaultThinking = [
  "Reading the request. ",
  "The user asked for the default script, ",
  "so I will show every kind of item.",
];

export const defaultMessage = [
  "Here is the plan:\n\n",
  "1. Read the folder listing.\n",
  "2. Add a test for it.\n\n",
  "```ts\n",
  'expect(names(listing)).toEqual(["api", "web"]);\n',
  "```\n",
];

export const closingMessage = "All done: every kind of item is in the timeline.";

/** The changes of the default script's edit: one of each kind, and a binary file. */
export const defaultChanges = [
  {
    change: "added",
    path: "src/folders.test.ts",
    binary: false,
    hunks: [
      {
        oldStart: 0,
        newStart: 1,
        lines: [
          { kind: "added", text: 'test("lists folders", () => {' },
          { kind: "added", text: '  expect(names(listing)).toEqual(["api", "web"]);' },
          { kind: "added", text: "});" },
        ],
      },
    ],
    linesOmitted: 0,
  },
  {
    change: "modified",
    path: "src/folders.ts",
    binary: false,
    hunks: [
      {
        oldStart: 12,
        newStart: 12,
        lines: [
          { kind: "context", text: "export function names(listing) {" },
          { kind: "removed", text: "  return [];" },
          { kind: "added", text: "  return listing.entries.map((entry) => entry.name);" },
          { kind: "context", text: "}" },
        ],
      },
    ],
    linesOmitted: 0,
  },
  {
    change: "deleted",
    path: "src/old-folders.ts",
    binary: false,
    hunks: [
      { oldStart: 1, newStart: 0, lines: [{ kind: "removed", text: "export const old = true;" }] },
    ],
    linesOmitted: 0,
  },
  {
    change: "renamed",
    path: "src/listing.ts",
    oldPath: "src/list.ts",
    binary: false,
    hunks: [],
    linesOmitted: 0,
  },
  { change: "modified", path: "assets/folder.png", binary: true, linesOmitted: 0 },
];

/** The text of the `large` script's message: half again as long as an item may be. */
export function largeMessageText(): string {
  return numberedLines("the long message goes on", 1.5 * 1024 * 1024);
}

/** The output of the `large` script's command: half again as long as an item may be. */
export function largeOutputText(): string {
  return numberedLines("the build log goes on", 1.5 * 1024 * 1024);
}

function numberedLines(words: string, length: number): string {
  const lines: string[] = [];
  let total = 0;
  for (let number = 1; total < length; number++) {
    const line = `Line ${String(number).padStart(6, "0")}: ${words}.\n`;
    lines.push(line);
    total += line.length;
  }
  return lines.join("");
}

/** The changes of the `large` script's edit: three files whose lines pass the item limit. */
export function largeChanges(): Record<string, unknown>[] {
  return ["data/one.txt", "data/two.txt", "data/three.txt"].map((path, file) => ({
    change: "modified",
    path,
    binary: false,
    hunks: [
      {
        oldStart: 1,
        newStart: 1,
        lines: Array.from({ length: 12_000 }, (_, index) => ({
          kind: index % 2 === 0 ? "removed" : "added",
          text: `File ${file + 1}, line ${String(index + 1).padStart(5, "0")}: a line of data that was changed.`,
        })),
      },
    ],
    linesOmitted: 0,
  }));
}

/** The size of the `flood` script's output: 64 MiB. */
export const floodBytes = 64 * 1024 * 1024;

export const scripts: Record<string, Script> = {
  async default(player) {
    const [first = "", ...rest] = defaultThinking;
    const thinking = await Item.add(player, { kind: "thinking", text: first, streaming: true });
    await stream(player, thinking, rest, 50);
    await thinking.change({ streaming: false });

    const message = await Item.add(player, agent("", true));
    await stream(player, message, defaultMessage, 40);
    await message.change({ streaming: false });

    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "pnpm test",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    const lines = Array.from({ length: 10 }, (_, index) => `✓ test ${index + 1} passed\n`);
    await stream(player, command, lines, 100);
    await command.changeTool({ exitCode: 0 }, { status: "done" });

    const read = await Item.add(
      player,
      running({ kind: "read", path: "src/folders.ts", lines: { first: 10, last: 42 } }),
    );
    await player.sleep(30);
    await read.change({ status: "done" });

    const search = await Item.add(
      player,
      running({
        kind: "search",
        query: "names(",
        path: "src",
        results: null,
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await search.changeTool(
      { results: 2, output: "src/folders.ts:12\nsrc/folders.test.ts:2\n" },
      { status: "done" },
    );

    const fetch = await Item.add(
      player,
      running({
        kind: "fetch",
        url: "https://example.com/folders",
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await fetch.changeTool(
      { output: "# Folders\n\nA folder holds entries.\n" },
      { status: "done" },
    );

    const other = await Item.add(
      player,
      running({
        kind: "other",
        name: "lookup_issue",
        summary: "Look up issue 36",
        input: '{"number":36}',
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await other.changeTool({ output: '{"state":"open"}' }, { status: "done" });

    const edit = await Item.add(
      player,
      running({ kind: "edit", changes: defaultChanges, changesOmitted: 0 }),
    );
    await player.sleep(50);
    await edit.change({ status: "done" });

    await Item.add(player, agent(closingMessage, false));
    await player.emit(done);
  },

  async tools(player) {
    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "pnpm lint",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    await player.sleep(30);
    await command.append("src/folders.ts:3:7: error: 'unused' is never read\n");
    await command.changeTool({ exitCode: 2 }, { status: "failed" });

    const search = await Item.add(
      player,
      running({
        kind: "search",
        query: "nothing matches this",
        path: null,
        results: null,
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await search.changeTool({ results: 0 }, { status: "done" });

    const other = await Item.add(
      player,
      running({
        kind: "other",
        name: "deploy",
        summary: "Deploy the preview",
        input: '{"target":"preview"}',
        output: null,
        outputTruncated: false,
      }),
    );
    await player.sleep(30);
    await other.changeTool({ output: "The preview is not set up" }, { status: "failed" });
    await player.emit(done);
  },

  async fail(player) {
    const message = await Item.add(player, agent("I started on it, ", true));
    await stream(player, message, ["but something went wrong."], 50);
    await player.sleep(20);
    await player.emit({
      type: "turn-ended",
      outcome: "failed",
      error: "The fake agent failed on purpose",
    });
  },

  async slow(player) {
    await slow(player);
  },

  async deaf(player) {
    await slow(player);
  },

  async crash(player) {
    await Item.add(player, agent("Starting the build", true));
    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "pnpm build",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    await command.append("Compiling...\n");
    await player.sleep(50);
    await player.exit(1);
  },

  async recall(player) {
    await Item.add(player, agent(`Opened with the reference ${player.reference ?? "none"}`, false));
    await player.emit(done);
  },

  async exit(player) {
    await Item.add(player, agent("Done, and this agent exits now.", false));
    await player.emit(done);
    await player.sleep(50);
    await player.exit(0);
  },

  async large(player) {
    const message = await Item.add(player, agent("", true));
    for (const piece of pieces(largeMessageText(), 64 * 1024)) {
      player.check();
      await message.append(piece);
    }
    await message.change({ streaming: false });

    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "cat build.log",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    for (const piece of pieces(largeOutputText(), 64 * 1024)) {
      player.check();
      await command.append(piece);
    }
    await command.changeTool({ exitCode: 0 }, { status: "done" });

    const edit = await Item.add(
      player,
      running({ kind: "edit", changes: largeChanges(), changesOmitted: 0 }),
    );
    await edit.change({ status: "done" });
    await player.emit(done);
  },

  async flood(player) {
    const command = await Item.add(
      player,
      running({
        kind: "command",
        command: "yes",
        output: null,
        outputTruncated: false,
        exitCode: null,
      }),
    );
    const piece = "y\n".repeat(32 * 1024);
    for (let written = 0; written < floodBytes; written += piece.length) {
      // A pause of no time now and then lets an interrupt or a closed input arrive.
      if (written % (16 * piece.length) === 0) await player.sleep(0);
      await command.append(piece);
    }
    await command.changeTool({ exitCode: 0 }, { status: "done" });
    await player.emit(done);
  },

  async silent(player) {
    await player.emit(done);
  },

  async bad(player) {
    // An item that fails the schema: its text is not a string.
    await player.emit({
      type: "item-added",
      key: player.key(),
      content: { kind: "agent", author: fakeAuthor, model: fakeModel, text: 42, streaming: false },
    });
    // A change for a key never added.
    await player.emit({
      type: "item-changed",
      key: "never-added",
      content: agent("Changed", false),
    });
    await Item.add(player, agent("Only this message is valid.", false));
    await player.emit(done);
    // An item after the turn's end.
    await player.emit({ type: "item-added", key: player.key(), content: agent("Too late", false) });
  },
};

/** A message that streams for 60 seconds, a piece every half second. */
async function slow(player: Player): Promise<void> {
  const message = await Item.add(player, agent("Working", true));
  for (let piece = 0; piece < 120; piece++) {
    await player.sleep(500);
    await message.append(" and working");
  }
  await message.change({ streaming: false });
  await player.emit(done);
}

/** The scripts that ignore an interrupt. */
export const deafScripts: ReadonlySet<string> = new Set(["deaf"]);

/** The name of the script a message plays: its first word, or `default`. */
export function scriptName(text: string): string {
  const [first = ""] = text.trim().split(/\s+/u);
  return Object.hasOwn(scripts, first) ? first : "default";
}
