import type { FileChange, Hunk } from "../diff/model";
import type { Tool, ToolStatus } from "../timeline/model";
import type { ItemDraft, ScriptItem } from "./mock";

/*
  Tool calls for the sample set's timelines and scripts.
*/

/** A tool call as the sample set writes it. */
export function toolCall(
  id: string,
  time: number,
  tool: Tool,
  status: ToolStatus = "done",
  duration: number | null = status === "running" ? null : 400,
): ItemDraft {
  return { id, kind: "tool", tool, status, duration, time };
}

/** A tool call as a script adds it, running. */
export function runningTool(id: string, tool: Tool): ScriptItem {
  return { id, kind: "tool", tool, status: "running", duration: null };
}

/**
  A hunk from lines written as a diff would: " " for context, "+" for added and "-" for
  removed, then the text.
*/
export function hunk(oldStart: number, newStart: number, lines: readonly string[]): Hunk {
  return {
    oldStart,
    newStart,
    lines: lines.map((line) => ({
      kind: line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "context",
      text: line.slice(1),
    })),
  };
}

/** A file added with the given lines. */
export function addedFile(path: string, lines: readonly string[]): FileChange {
  return {
    change: "added",
    path,
    binary: false,
    hunks:
      lines.length === 0
        ? []
        : [
            hunk(
              0,
              1,
              lines.map((line) => `+${line}`),
            ),
          ],
  };
}

const esc = "\u001b";
const green = (text: string) => `${esc}[32m${text}${esc}[39m`;
const dim = (text: string) => `${esc}[2m${text}${esc}[22m`;
const bold = (text: string) => `${esc}[1m${text}${esc}[22m`;

/** A test run's output, with terminal colour codes. */
export const colouredTestOutput = [
  `${esc}[?25l${bold(" RUN ")} ${dim("v5.1.2")} /home/dev/whaleshark/packages/ssh`,
  "",
  ` ${green("✓")} test/backoff.test.ts ${dim("(6 tests)")} 18ms`,
  ` ${green("✓")} test/ports.test.ts ${dim("(4 tests)")} 31ms`,
  ` ${green("✓")} test/reconnect.test.ts ${dim("(4 tests)")} 412ms`,
  "",
  `${dim(" Test Files ")} ${bold(green("3 passed"))} (3)`,
  `${dim("      Tests ")} ${bold(green("14 passed"))} (14)`,
  `${dim("   Duration ")} 1.84s`,
  `${esc}[?25h`,
].join("\n");

/** A build log longer than a tool line shows. */
export function longBuildOutput(lines = 2600): string {
  const out: string[] = ["> @whaleshark/desktop@0.0.1 build", "> vp build", ""];
  for (let index = 1; out.length < lines - 3; index++) {
    const chunk = `assets/chunk-${(index * 7919).toString(16).padStart(6, "0")}.js`;
    out.push(`transforming (${index}) src/${chunk.replace("assets/", "")}`);
    if (index % 40 === 0) out.push(`dist/${chunk}  ${(index * 13) % 900}.${index % 10} kB`);
  }
  out.push("", `✓ built in 2m 04s`, "Done.");
  return out.join("\n");
}

/** A progress bar drawn with carriage returns and backspaces, then a last line. */
export function progressOutput(): string {
  let out = "Writing lines\n";
  for (let percent = 0; percent <= 60; percent += 10) {
    const bar = "#".repeat(percent / 10).padEnd(10, ".");
    out += `\r[${bar}] ${percent}%`;
  }
  out += " |\b/\b-\b\\";
  return out;
}

/** The lines of a lockfile, for an added file of more than 2,000 lines. */
export function lockfileLines(count = 3240): string[] {
  const lines = ["lockfileVersion: '9.0'", "", "packages:", ""];
  for (let index = 0; lines.length < count; index++) {
    const name = `package-${index.toString(36)}`;
    lines.push(
      `  ${name}@1.${index % 20}.${index % 7}:`,
      `    resolution: {integrity: sha512-${(index * 2654435761).toString(36)}==}`,
      `    engines: {node: '>=18'}`,
      "",
    );
  }
  return lines.slice(0, count);
}

/** A change of more than 20 lines to a file in a known language. */
export function sidebarChange(): FileChange {
  const removed = [
    "export function SessionLists({ sessions }: { sessions: readonly Session[] }) {",
    "  const sorted = [...sessions].sort(byActivity);",
    "  return (",
    '    <ul aria-label="Sessions">',
    "      {sorted.map((session) => (",
    "        <SessionRow key={session.id} session={session} />",
    "      ))}",
    "    </ul>",
    "  );",
    "}",
  ];
  const added = [
    "/** Rows are drawn again only when their session changes. */",
    "const MemoRow = memo(SessionRow, (before, after) => before.session === after.session);",
    "",
    "export function SessionLists({ sessions }: { sessions: readonly Session[] }) {",
    "  // Sorting 2,000 sessions on every render took 9ms. It now runs when the list changes.",
    "  const sorted = useMemo(() => [...sessions].sort(byActivity), [sessions]);",
    "  const pinned = useMemo(() => sorted.filter((session) => session.pinnedAt !== null), [sorted]);",
    "  const rest = useMemo(() => sorted.filter((session) => session.pinnedAt === null), [sorted]);",
    "  return (",
    "    <>",
    "      {pinned.length > 0 ? (",
    '        <ul aria-label="Pinned">',
    "          {pinned.map((session) => (",
    "            <MemoRow key={session.id} session={session} />",
    "          ))}",
    "        </ul>",
    "      ) : null}",
    '      <ul aria-label="Sessions">',
    "        {rest.map((session) => (",
    "          <MemoRow key={session.id} session={session} />",
    "        ))}",
    "      </ul>",
    "    </>",
    "  );",
    "}",
  ];
  return {
    change: "modified",
    path: "apps/web/src/sessions/SessionLists.tsx",
    binary: false,
    hunks: [
      hunk(1, 1, [
        ' import { memo, useMemo } from "react";',
        '-import { SessionRow } from "./SessionRow";',
        '+import { SessionRow, type SessionRowProps } from "./SessionRow";',
        ' import { byActivity, type Session } from "./model";',
      ]),
      hunk(42, 42, [
        " ",
        ...removed.map((line) => `-${line}`),
        ...added.map((line) => `+${line}`),
        " ",
        " /** The row a keyboard user lands on first. */",
      ]),
    ],
  };
}

/** The edit of several files in the SSH tunnel session. */
export const tunnelEdit: Tool = {
  kind: "edit",
  changes: [
    {
      change: "modified",
      path: "packages/ssh/src/tunnel.ts",
      binary: false,
      hunks: [
        hunk(84, 84, [
          " async reconnect(reason: DisconnectReason): Promise<void> {",
          '   if (this.state === "closed") return;',
          "-  await sleep(2000);",
          "-  await this.openForward(this.config.port);",
          "+  const delay = this.backoff.nextDelayMs();",
          '+  this.emit("reconnecting", { reason, delay });',
          "+  await this.ports.releaseStale(this.config.port);",
          "+  await sleep(delay, this.abortController.signal);",
          "+  await this.connectWithBackoff(this.config);",
          " }",
          " ",
        ]),
        hunk(118, 126, [
          " private async onKeepaliveTimeout(): Promise<void> {",
          "-  this.socket.destroy();",
          '+  this.socket.destroy(new Error("keepalive_timeout"));',
          "+  await this.ports.closePendingSockets();",
          '+  void this.reconnect("keepalive_timeout");',
          " }",
          " ",
          " getStatus(): TunnelStatus {",
          " \treturn { state: this.state, forwards: this.ports.list(), retries: 0 };",
          " }",
        ]),
      ],
    },
    {
      change: "modified",
      path: "packages/ssh/src/ports.ts",
      binary: false,
      hunks: [
        hunk(31, 31, [
          " export class PortTable {",
          "+  /** Closes listeners left bound by a dropped tunnel before the port is bound again. */",
          "+  async releaseStale(port: number): Promise<void> {",
          "+    const stale = this.listeners.get(port);",
          "+    if (!stale) return;",
          "+    await new Promise<void>((resolve) => stale.close(() => resolve()));",
          "+    this.listeners.delete(port);",
          "+  }",
          " ",
        ]),
      ],
    },
    addedFile("packages/ssh/test/reconnect.test.ts", [
      'import { expect, test, vi } from "vite-plus/test";',
      'import { SshTunnel } from "../src/tunnel";',
      "",
      'test("a dropped keepalive releases the port before reconnecting", async () => {',
      "  vi.useFakeTimers();",
      "  const tunnel = new SshTunnel(fakeConfig());",
      "  await tunnel.dropKeepalive();",
      "  expect(tunnel.ports.list()).toEqual([]);",
      "});",
    ]),
    {
      change: "deleted",
      path: "packages/ssh/src/fixed-retry.ts",
      binary: false,
      hunks: [
        hunk(1, 0, [
          "-/** Retries after a fixed delay. Replaced by backoff.ts. */",
          "-export const retryDelayMs = 2000;",
          "-",
          "-export function shouldRetry(attempt: number): boolean {",
          "-  return attempt < 10;",
          "-}",
        ]),
      ],
    },
    {
      change: "renamed",
      oldPath: "packages/ssh/src/retry.ts",
      path: "packages/ssh/src/backoff.ts",
      binary: false,
      hunks: [
        hunk(1, 1, [
          "-export class Retry {",
          "+export class Backoff {",
          "   constructor(private readonly options: BackoffOptions) {}",
        ]),
      ],
    },
    {
      change: "renamed",
      oldPath: "packages/ssh/docs/retry.md",
      path: "packages/ssh/docs/backoff.md",
      binary: false,
      hunks: [],
    },
    {
      change: "added",
      path: "packages/ssh/test/fixtures/dropped-keepalive.pcap",
      binary: true,
    },
  ],
};

/** The edit the working sessions' script plays. */
export const scriptedEdit: Tool = {
  kind: "edit",
  changes: [
    {
      change: "modified",
      path: "apps/web/src/diff/rows.ts",
      binary: false,
      hunks: [
        hunk(12, 12, [
          " export function visibleRows(scrollTop: number, height: number, total: number) {",
          "-  return { first: 0, last: total };",
          "+  const overscan = 20;",
          "+  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);",
          "+  const last = Math.min(total, Math.ceil((scrollTop + height) / rowHeight) + overscan);",
          "+  return { first, last };",
          " }",
        ]),
      ],
    },
  ],
};

const hiddenCodes = [
  0x061c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060,
  0x2061, 0x2062, 0x2063, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff,
];

export const hiddenCharacterLines = hiddenCodes.map(
  (code) =>
    `U+${code.toString(16).toUpperCase().padStart(4, "0")}: left${String.fromCharCode(code)}right`,
);

const rightToLeftOverride = String.fromCharCode(0x202e);
const zeroWidthSpace = String.fromCharCode(0x200b);
const zeroWidthJoiner = String.fromCharCode(0x200d);
const leftToRightIsolate = String.fromCharCode(0x2066);
const popDirectionalIsolate = String.fromCharCode(0x2069);
const byteOrderMark = String.fromCharCode(0xfeff);
const wordJoiner = String.fromCharCode(0x2060);

export const hiddenCharacterTools = {
  command: {
    kind: "command",
    command: `cat fixtures/report${rightToLeftOverride}gnp.js`,
    output: [
      "line 2980: ok",
      "line 2981: ok",
      `line 2982: invoice${zeroWidthSpace}total`,
      "line 2983: ok",
    ].join("\n"),
    outputTruncated: true,
    exitCode: 0,
  },
  read: { kind: "read", path: `fixtures/${zeroWidthSpace}bidi.txt`, lines: null },
  search: {
    kind: "search",
    query: `check${zeroWidthJoiner}Agents`,
    path: `apps/${leftToRightIsolate}server${popDirectionalIsolate}`,
    results: 1,
    output: `apps/server/src/health.ts:22:async function check${zeroWidthJoiner}Agents()`,
  },
  fetch: {
    kind: "fetch",
    url: `http://127.0.0.1:8080/health${byteOrderMark}?verbose=1`,
    output: '{ "status": "ok" }',
  },
  other: {
    kind: "other",
    name: `inspect${wordJoiner}text`,
    summary: `${hiddenCodes.length} characters`,
    input: JSON.stringify({ file: "fixtures/bidi.txt" }),
    output: hiddenCharacterLines.join("\n"),
  },
} as const satisfies Record<string, Tool>;

export const cutEdit: Tool = {
  kind: "edit",
  changes: [
    {
      change: "modified",
      path: "fixtures/bidi.txt",
      binary: false,
      hunks: [
        hunk(
          1,
          1,
          hiddenCharacterLines.map((line) => `+${line}`),
        ),
      ],
      linesOmitted: 1240,
    },
  ],
  changesOmitted: 3,
};
