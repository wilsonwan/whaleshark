import { approvalChoices, type Request } from "../requests/model";
import type { ItemDraft, Script, ScriptStep } from "./mock";
import {
  addedFile,
  colouredTestOutput,
  cutEdit,
  hiddenCharacterTools,
  hunk,
  lockfileLines,
  longBuildOutput,
  progressOutput,
  runningTool,
  scriptedEdit,
  sidebarChange,
  toolCall,
  tunnelEdit,
} from "./sample-tools";

/*
  The sample set's timelines and scripts. Times are relative to the moment the app starts.
*/

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const claude = { author: "Claude Code", model: "Opus (High)" } as const;
const codex = { author: "Codex", model: null } as const;

/** The session whose messages show every Markdown element. */
export const markdownSession = "s09";
/** The session with 2,000 items. */
export const longSession = "s14";
/** The session with edits and tool lines of every kind, which the smoke check opens. */
export const toolSession = "s01";
/** The sessions that play a script after start. */
export const scriptedSessions = ["s07", "s08"] as const;

const fence = "```";

/**
  The open request of each sample session that needs the user, with how long ago it was made.
  Each is also the last item of its session's timeline.
*/
export const sampleRequests: Readonly<Record<string, readonly [request: Request, ago: number]>> = {
  s01: [
    {
      id: "req1",
      kind: "approval",
      title: "Run a command",
      reason: "The tunnel stays down until its service restarts.",
      subject: { kind: "command", command: "systemctl --user restart whaleshark-tunnel.service" },
      choices: approvalChoices([
        { id: "once", label: "Approve once", allows: true },
        { id: "session", label: "Approve for session", allows: true },
        { id: "deny", label: "Deny", allows: false },
      ]),
    },
    2 * minute,
  ],
  s02: [
    {
      id: "req1",
      kind: "question",
      questions: [
        {
          header: "Retry-After",
          text: "Which form of the Retry-After header should the gateway send?",
          multiple: false,
          written: true,
          options: [
            { label: "Seconds", description: "A delay in seconds, such as 120." },
            { label: "HTTP date", description: "The time to retry, as an HTTP date." },
            {
              label: "Both",
              description: "Seconds to clients that ask for them, a date to others.",
            },
          ],
        },
      ],
    },
    6 * minute,
  ],
  s03: [
    {
      id: "req1",
      kind: "secret",
      what: "Passphrase for the release signing key",
      why: "To sign the Linux and Android builds.",
    },
    25 * minute,
  ],
  s04: [
    {
      id: "req1",
      kind: "trust",
      folder: "/home/dev/code/api-gateway",
      why: "The vendored migration scripts run only in a folder you trust.",
    },
    50 * minute,
  ],
};

/** The open request item at the end of a sample session's timeline. */
function openRequestItem(session: string, start: number): ItemDraft {
  const [{ id, ...details }, ago] = sampleRequests[session]!;
  return {
    id,
    kind: "request",
    request: id,
    details,
    outcome: "open",
    time: start - ago,
  } as ItemDraft;
}

const markdownShowcase = `# Reconnect audit

## What I checked

### Heartbeats

#### Close codes

##### Buffers

###### Notes

The socket reconnects with *jittered* backoff, and **stale listeners** are drained first. The old fixed delay is ~~gone~~, and \`reconnect()\` now takes a reason.
This line ends with a hard break\\
so this one starts on its own line.

1. Drop the heartbeat for 30 seconds.
2. Watch the client reconnect.
   - It waits 500ms first.
   - Then it doubles, up to 30s.
     - With jitter of up to 20%.
3. Check the server log.

- [x] Reconnect with backoff
- [x] Drain stale listeners
- [ ] Cover half-open sockets with a test

> A half-open socket looks alive until the next write.
> The heartbeat is what finds it.

| Case | Before | After |
| :--- | :----: | ----: |
| Dropped heartbeat | 2s fixed | 0.5s to 30s |
| Server restart | stuck | recovers |
| Network change | \`ECONNRESET\` | recovers |

---

${fence}ts
export async function reconnect(reason: DisconnectReason): Promise<void> {
  if (this.state === "closed") return;
  const delay = this.backoff.nextDelayMs(); // jittered
  this.emit("reconnecting", { reason, delay });
  await sleep(delay, this.abortController.signal);
}
${fence}

${fence}python
def next_delay(attempt: int, base: float = 0.5, cap: float = 30.0) -> float:
    """Exponential backoff with full jitter."""
    return random.uniform(0, min(cap, base * 2 ** attempt))
${fence}

${fence}rust
fn next_delay(attempt: u32) -> Duration {
    let ms = 500u64.saturating_mul(1 << attempt.min(6));
    Duration::from_millis(ms.min(30_000))
}
${fence}

${fence}go
func nextDelay(attempt int) time.Duration {
	d := 500 * time.Millisecond << attempt
	if d > 30*time.Second {
		return 30 * time.Second
	}
	return d
}
${fence}

${fence}json
{ "minMs": 500, "maxMs": 30000, "jitter": 0.2, "enabled": true }
${fence}

${fence}sh
pnpm test --filter ssh -- reconnect
${fence}

${fence}TS
const aliased: string = "a fence written as TS";
${fence}

${fence}
A block with no language is drawn as plain text.
${fence}

${fence}zorblang
frobnicate the widgets until they gleam
${fence}

    an indented code block
    keeps its indentation

Links: [the WebSocket spec](https://websockets.spec.whatwg.org/), <https://example.com/autolink>, www.example.com and ops@example.com.

These stay text: [a relative link](docs/reconnect.md) and [a script link](javascript:alert(1)).

Images are never loaded: ![Reconnect timing chart](https://example.com/chart.png) and ![](https://example.com/no-alt.png).

Raw HTML is shown as text: <script>alert("hi")</script> and <img src=x onerror="alert(1)">.

<div>
A raw HTML block stays text too.
</div>`;

const longWord = "Supercalifragilisticexpialidocious".repeat(9);

const edgeCases = {
  user: `Three things for the release checklist:
check the changelog,
tag the commit,
and attach the APK.`,
  long: `This word has no spaces and must wrap inside the column: ${longWord}`,
  table: `| Platform | Artefact | Size | Signed | Notarised | Checksum | Uploaded | Smoke test | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Linux x64 | whaleshark-0.0.1-x86_64.AppImage | 128 MB | yes | not applicable | sha256:8f2c1d… | pending | passed | built on build-linux |
| macOS arm64 | Whaleshark-0.0.1-arm64.dmg | 141 MB | yes | pending | sha256:41aa90… | pending | passed | needs the notary key |
| Android | whaleshark-0.0.1.apk | 38 MB | yes | not applicable | sha256:c0ffee… | pending | not run | signed with the release key |`,
  code: `${fence}sh
gh release create v0.0.1 dist/whaleshark-0.0.1-x86_64.AppImage dist/Whaleshark-0.0.1-arm64.dmg dist/whaleshark-0.0.1.apk --title "Whaleshark v0.0.1" --notes-file CHANGELOG.md --draft --target first-version
${fence}`,
};

/** A short exchange for a session with nothing else to show. */
function exchange(title: string, at: number, agent: { author: string; model: string | null }) {
  return [
    { id: "u1", kind: "user", text: title, time: at },
    {
      id: "a1",
      kind: "agent",
      ...agent,
      text: `I looked into this. ${title} is done on this branch, and the tests pass.`,
      streaming: false,
      time: at + 2 * minute,
    },
  ] satisfies ItemDraft[];
}

function longTimeline(start: number): ItemDraft[] {
  const items: ItemDraft[] = [];
  const count = 2000;
  // An item every four hours, ending a day before start: over 300 days.
  const time = () => start - day - (count - items.length) * 4 * hour;
  const id = () => `m${items.length}`;
  for (let round = 1; items.length < count; round++) {
    items.push({
      id: id(),
      kind: "user",
      text: `Check the memory limit of container ${round}.\nIt was restarted overnight.`,
      time: time(),
    });
    // Every fifth round, the agent looks before it answers.
    if (round % 5 === 0) {
      items.push(
        toolCall(id(), time(), {
          kind: "read",
          path: `deploy/containers/${round}.yaml`,
          lines: null,
        }),
      );
      items.push(
        toolCall(
          id(),
          time(),
          {
            kind: "command",
            command: `kubectl top pod container-${round}`,
            output: `NAME             CPU(cores)   MEMORY(bytes)\ncontainer-${round}   120m         ${200 + (round % 50) * 7}Mi`,
            exitCode: 0,
          },
          "done",
          1300,
        ),
      );
    }
    items.push({
      id: id(),
      kind: "agent",
      ...(round % 3 === 0 ? claude : codex),
      text: `Container ${round} peaks at ${200 + (round % 50) * 7} MiB under load, against a limit of 512 MiB. The restart came from a node drain, not from the limit. I left the limit as it is.`,
      streaming: false,
      time: time(),
    });
  }
  return items.slice(0, count);
}

/** Every session's timeline. Sessions not listed here have none. */
export function sampleTimelines(start: number): Record<string, ItemDraft[]> {
  const ago = (time: number) => start - time;
  const review = {
    kind: "subagent",
    name: "API reviewer",
    time: ago(3 * hour),
    depth: 1,
    progress: null,
    result: null,
    resultCut: false,
    duration: null,
  } as const;
  return {
    s01: [
      {
        id: "u1",
        kind: "user",
        from: { session: "s05" },
        text: "Make the SSH tunnel reconnect with exponential backoff and release stale forwarded ports before rebinding. Verify with the ssh package test suite on `build-linux`.",
        time: ago(14 * minute),
      },
      toolCall(
        "r1",
        ago(13 * minute + 50_000),
        { kind: "read", path: "packages/ssh/src/tunnel.ts", lines: { first: 80, last: 140 } },
        "done",
        120,
      ),
      toolCall(
        "q1",
        ago(13 * minute + 45_000),
        {
          kind: "search",
          query: "keepalive",
          path: "packages/ssh",
          results: 12,
          output: [
            "packages/ssh/src/tunnel.ts:31:  private keepaliveTimer: Timer | null = null;",
            "packages/ssh/src/tunnel.ts:88:    this.keepaliveTimer = setInterval(() => this.ping(), 15_000);",
            "packages/ssh/src/tunnel.ts:126:  private async onKeepaliveTimeout(): Promise<void> {",
            "packages/ssh/src/config.ts:12:  keepaliveIntervalMs: number;",
            "packages/ssh/src/config.ts:13:  keepaliveCountMax: number;",
            'packages/ssh/test/tunnel.test.ts:40:test("a missed keepalive closes the socket", async () => {',
          ].join("\n"),
        },
        "done",
        340,
      ),
      toolCall(
        "r2",
        ago(13 * minute + 40_000),
        { kind: "read", path: "packages/ssh/src/ports.ts", lines: null },
        "done",
        60,
      ),
      {
        id: "a1",
        kind: "agent",
        ...claude,
        text: "I found two causes in the tunnel lifecycle: dropped keepalives leave the local forward socket bound, and retry delays stayed fixed at 2s. I updated `tunnel.ts` and `ports.ts` to drain active listeners before reconnecting with jittered backoff.",
        streaming: false,
        time: ago(12 * minute + 30_000),
      },
      toolCall("e1", ago(12 * minute), tunnelEdit, "done", 1200),
      toolCall(
        "c1",
        ago(11 * minute + 30_000),
        {
          kind: "command",
          command: "pnpm test --filter @whaleshark/ssh",
          output: colouredTestOutput,
          exitCode: 0,
        },
        "done",
        8400,
      ),
      {
        id: "a2",
        kind: "agent",
        ...claude,
        text: "All 14 tests pass on `build-linux`. Next I need to restart the user tunnel service to test recovery from a real dropped socket.",
        streaming: false,
        time: ago(11 * minute),
      },
      {
        kind: "page",
        id: "backoff",
        page: "backoff",
        title: "Tunnel backoff and recovery",
        size: 1420,
        removed: false,
        time: ago(10 * minute + 50_000),
      },
      openRequestItem("s01", start),
    ],
    s02: [
      ...exchange("Fix the rate-limit retry headers", ago(21 * minute), codex),
      openRequestItem("s02", start),
    ],
    s03: [
      ...exchange("Sign the release builds", ago(41 * minute), claude),
      openRequestItem("s03", start),
    ],
    s04: [
      ...exchange("Run the vendored migration scripts", ago(56 * minute), codex),
      openRequestItem("s04", start),
    ],
    s05: [
      { id: "u1", kind: "user", text: edgeCases.user, time: ago(70 * minute) },
      {
        id: "a1",
        kind: "agent",
        ...claude,
        text: `Here is where each artefact stands:\n\n${edgeCases.table}\n\nTo publish them as a draft:\n\n${edgeCases.code}`,
        streaming: false,
        time: ago(68 * minute),
      },
      { id: "u2", kind: "user", text: edgeCases.long, time: ago(65 * minute) },
      toolCall(
        "c1",
        ago(67 * minute),
        {
          kind: "command",
          command:
            'gh release create v0.0.1 dist/* --title "Whaleshark v0.0.1" \\\n  --notes-file CHANGELOG.md --draft',
          output: null,
          exitCode: null,
        },
        "declined",
        null,
      ),
      {
        id: "a2",
        kind: "agent",
        ...codex,
        text: "It wraps. The column keeps its width.",
        streaming: false,
        time: ago(64 * minute),
      },
      {
        id: "a3",
        kind: "agent",
        ...claude,
        text: "I checked the changelog too. It lists every merged pull request.",
        streaming: false,
        time: ago(60 * minute),
      },
      {
        id: "report",
        kind: "user",
        time: ago(14 * minute),
        from: { session: "s09" },
        text: "Subagent report: Audit WebSocket reconnects. The reconnect tests passed.",
      },
    ],
    s06: [
      ...exchange("Update the OpenAPI spec", ago(3 * hour + 5 * minute), codex),
      {
        id: "scope",
        kind: "request",
        request: "scope",
        details: {
          kind: "question",
          questions: [
            {
              header: null,
              text: "Which responses need a retry header?",
              multiple: false,
              options: [],
              written: true,
            },
          ],
        },
        outcome: "answered",
        answers: [{ chosen: [], written: "Only rate-limited responses." }],
        answeredBy: { session: "s02" },
        time: ago(3 * hour + 2 * minute),
      },
      {
        id: "examples",
        kind: "request",
        request: "examples",
        details: {
          kind: "question",
          questions: [
            {
              header: null,
              text: "Do you have an example response?",
              multiple: false,
              options: [],
              written: true,
            },
          ],
        },
        outcome: "dismissed",
        answeredBy: { session: "s02" },
        time: ago(3 * hour + minute),
      },
      {
        id: "k1",
        kind: "compaction",
        automatic: false,
        status: "done",
        tokensBefore: 168_000,
        tokensAfter: 24_000,
        time: ago(3 * hour),
      },
      {
        ...review,
        id: "validate-examples",
        description: "Validate the response examples",
        status: "done",
        result: "All **12 examples** match the response schema.",
        duration: 4200,
      },
      {
        ...review,
        id: "preview",
        description: "Check the hosted preview",
        status: "failed",
        error: "The preview timed out.",
      },
      {
        ...review,
        id: "links",
        name: null,
        description: "Check external links",
        status: "stopped",
      },
      {
        ...review,
        id: "endpoints",
        description: "Compare the documented endpoints with the router",
        status: "running",
        progress: { toolUses: 3, tokens: 740, lastTool: "Read", summary: "Checking route names" },
      },
    ],
    s11: [],
    s07: [
      {
        id: "u1",
        kind: "user",
        text: "Add virtualised scrolling to the diff view, so a 20,000-line diff scrolls smoothly.",
        attachments: [
          {
            id: "sample-diff",
            kind: "image",
            mediaType: "image/png",
            name: "diff.png",
            size: 20_480,
          },
        ],
        time: ago(3 * minute),
      },
    ],
    s08: [
      {
        id: "u1",
        kind: "user",
        text: "Index the repository's search tokens\nand tell me how long it takes.",
        time: ago(1 * minute),
      },
      {
        id: "k1",
        kind: "compaction",
        automatic: false,
        status: "running",
        tokensBefore: 22_000,
        tokensAfter: null,
        time: ago(50_000),
      },
      {
        id: "th1",
        kind: "thinking",
        text: "The tokenizer is the slow part, so I will start there",
        streaming: true,
        time: ago(45_000),
      },
      toolCall(
        "r1",
        ago(30_000),
        { kind: "read", path: "crates/index/src/tokenizer.rs", lines: null },
        "running",
      ),
    ],
    [markdownSession]: [
      {
        id: "u1",
        kind: "user",
        text: "Audit the WebSocket reconnects. Show me what you checked, in **Markdown**.",
        time: ago(20 * minute),
      },
      {
        id: "a1",
        kind: "agent",
        ...claude,
        text: markdownShowcase,
        streaming: false,
        time: ago(15 * minute),
      },
      {
        id: "a2",
        kind: "agent",
        ...codex,
        text: "I reviewed the change. The backoff cap matches the server's idle timeout.",
        streaming: false,
        time: ago(14 * minute),
      },
      { id: "notice", kind: "notice", text: "The **build** passed.", time: ago(13 * minute) },
    ],
    s10: [
      {
        id: "u1",
        kind: "user",
        text: "Benchmark the Postgres pooler at 2,000 connections.",
        time: ago(30 * minute),
      },
      {
        id: "a1",
        kind: "agent",
        ...codex,
        text: "Starting the benchmark with `pgbench -c 2000 -j 16 -T 300`.",
        streaming: false,
        time: ago(28 * minute),
      },
      toolCall(
        "c1",
        ago(27 * minute),
        {
          kind: "command",
          command: "pgbench -c 2000 -j 16 -T 300 -h 127.0.0.1 -p 6432 bench",
          output:
            'pgbench (17.2)\npgbench: error: connection to server at "127.0.0.1", port 6432 failed: FATAL:  no more connections allowed (max_client_conn)\npgbench: error: could not create connection for client 1024',
          exitCode: 2,
        },
        "failed",
        4200,
      ),
      toolCall(
        "c2",
        ago(26 * minute),
        {
          kind: "command",
          command: "pgbench -c 1000 -j 16 -T 300 -h 127.0.0.1 -p 6432 bench",
          output:
            "pgbench (17.2)\nstarting vacuum...end.\nprogress: 30.0 s, 18234.1 tps, lat 54.811 ms stddev 12.402, 0 failed\nprogress: 60.0 s, 17988.7 tps, lat 55.574 ms stddev 13.118, 0 failed",
          exitCode: null,
        },
        "cancelled",
        72_000,
      ),
      {
        id: "t1",
        kind: "turn-end",
        outcome: "failed",
        error: "The plan limit was reached.",
        limit: { resetsAt: null },
        time: ago(22 * minute),
      },
    ],
    s12: [
      {
        id: "u1",
        kind: "user",
        text: "Find out why the terminal worker drops output after a long build.",
        attachments: [
          { id: "sample-build", kind: "file", mediaType: null, name: "build.log", size: 7_821 },
        ],
        time: ago(2 * hour + 10 * minute),
      },
      {
        id: "a1",
        kind: "agent",
        ...claude,
        text: "The worker reads output in 64 KiB chunks. I am checking what happens when the pipe fills.",
        streaming: false,
        time: ago(2 * hour + 5 * minute),
      },
      toolCall(
        "c1",
        ago(2 * hour + 4 * minute),
        {
          kind: "command",
          command: "pnpm build --filter @whaleshark/desktop",
          output: longBuildOutput(),
          exitCode: 0,
        },
        "done",
        125_000,
      ),
      toolCall(
        "c2",
        ago(2 * hour + 1 * minute),
        {
          kind: "command",
          command: "node scripts/flood-output.ts --lines 100000",
          output: progressOutput(),
          exitCode: null,
        },
        "cancelled",
        41_000,
      ),
      toolCall(
        "e1",
        ago(2 * hour + 30_000),
        {
          kind: "edit",
          changes: [
            {
              change: "modified",
              path: "apps/server/src/terminal/worker.ts",
              binary: false,
              hunks: [
                hunk(57, 57, [
                  " const reader = pipe.getReader();",
                  "-const chunkSize = 64 * 1024;",
                  "+const chunkSize = 256 * 1024;",
                ]),
              ],
            },
          ],
        },
        "failed",
        300,
      ),
      {
        id: "k1",
        kind: "compaction",
        automatic: false,
        status: "cancelled",
        tokensBefore: 61_000,
        tokensAfter: null,
        time: ago(2 * hour + 10_000),
      },
      { id: "t1", kind: "turn-end", outcome: "stopped", time: ago(2 * hour) },
    ],
    s13: [
      ...exchange("Tune the CI cache keys", ago(5 * hour + 3 * minute), claude),
      {
        id: "k1",
        kind: "compaction",
        automatic: true,
        status: "done",
        tokensBefore: 198_700,
        tokensAfter: null,
        time: ago(5 * hour),
      },
    ],
    [longSession]: longTimeline(start),
    s15: [
      {
        id: "u1",
        kind: "user",
        text: "Draft the copy for the settings window.",
        time: ago(3 * day + 5 * minute),
      },
      {
        id: "a1",
        kind: "agent",
        ...claude,
        text: "Starting with the General page: appearance, font and scale.",
        streaming: false,
        time: ago(3 * day + 3 * minute),
      },
      { id: "t1", kind: "turn-end", outcome: "interrupted", time: ago(3 * day) },
    ],
    s16: [
      {
        id: "u1",
        kind: "user",
        text: "Trace the slow health checks",
        time: ago(9 * day + 4 * minute),
      },
      toolCall(
        "o1",
        ago(9 * day + 3 * minute + 50_000),
        {
          kind: "other",
          name: "update_plan",
          summary: "3 steps",
          input: JSON.stringify(
            {
              plan: [
                { step: "Read the health endpoint", status: "in_progress" },
                { step: "Find the slow check", status: "pending" },
                { step: "Measure it", status: "pending" },
              ],
            },
            null,
            2,
          ),
          output: "Plan updated",
        },
        "done",
        20,
      ),
      toolCall(
        "f1",
        ago(9 * day + 3 * minute + 40_000),
        {
          kind: "fetch",
          url: "http://127.0.0.1:8080/health?verbose=1",
          output: JSON.stringify(
            {
              status: "ok",
              checks: { database: "4ms", disk: "1ms", agents: "2.8s", terminals: "3ms" },
            },
            null,
            2,
          ),
        },
        "done",
        2900,
      ),
      toolCall(
        "q1",
        ago(9 * day + 3 * minute + 30_000),
        { kind: "search", query: "healthTimeoutMs", path: null, results: 0, output: null },
        "done",
        210,
      ),
      toolCall(
        "q2",
        ago(9 * day + 3 * minute + 20_000),
        {
          kind: "search",
          query: "checkAgents",
          path: "apps/server/src",
          results: 1,
          output: "apps/server/src/health.ts:22:async function checkAgents(): Promise<Check> {",
        },
        "done",
        180,
      ),
      toolCall(
        "r1",
        ago(9 * day + 3 * minute + 10_000),
        { kind: "read", path: "apps/server/src/health.ts", lines: null },
        "done",
        40,
      ),
      toolCall(
        "o2",
        ago(9 * day + 3 * minute),
        { kind: "other", name: "list_mcp_resources", summary: null, input: null, output: null },
        "done",
        90,
      ),
      {
        id: "a1",
        kind: "agent",
        ...codex,
        text: "The agents check starts every agent's version command in turn, which takes 2.8 seconds. The other checks take under 5 milliseconds.",
        streaming: false,
        time: ago(9 * day),
      },
      {
        id: "u2",
        kind: "user",
        text: "Check the fixtures for hidden characters, on the newest server.",
        time: ago(9 * day - minute),
      },
      {
        id: "th1",
        kind: "thinking",
        text: "The fixtures may hold **bidirectional controls** and zero-width characters. I will look for them in the paths, the commands and the output, and then in the diff.",
        streaming: false,
        time: ago(9 * day - minute - 5_000),
      },
      toolCall("c2", ago(9 * day - minute - 10_000), hiddenCharacterTools.command, "done", 300),
      toolCall("r2", ago(9 * day - minute - 15_000), hiddenCharacterTools.read, "done", 20),
      toolCall("q3", ago(9 * day - minute - 20_000), hiddenCharacterTools.search, "done", 90),
      toolCall("f2", ago(9 * day - minute - 25_000), hiddenCharacterTools.fetch, "done", 40),
      toolCall("o3", ago(9 * day - minute - 30_000), hiddenCharacterTools.other, "done", 10),
      toolCall("e2", ago(9 * day - minute - 35_000), cutEdit, "done", 600),
      { id: "x1", kind: "unknown", time: ago(9 * day - minute - 40_000) },
      {
        id: "a2",
        kind: "agent",
        ...codex,
        text: "Each hidden character shows as a mark with its code point. The server cut the command's output, the diff and the edit to fit, and the line above this one is an item only a newer app can show.",
        streaming: false,
        time: ago(9 * day - 2 * minute),
      },
    ],
    s17: [
      ...exchange("Profile the sidebar render", ago(2 * day + 8 * minute), claude),
      {
        id: "t0",
        kind: "turn-end",
        outcome: "failed",
        error: "The session window is full.",
        limit: { resetsAt: ago(2 * day + 3 * minute) },
        time: ago(2 * day + 5 * minute),
      },
      {
        id: "n1",
        kind: "notice",
        text: "Whaleshark continued this session because the usage limit reset.",
        time: ago(2 * day + 2 * minute),
      },
      {
        id: "u2",
        kind: "user",
        automatic: "limit-reset",
        text: "Continue where you stopped. The usage limit that stopped your last turn has reset.",
        time: ago(2 * day + 2 * minute),
      },
      toolCall(
        "e1",
        ago(2 * day + 1 * minute),
        { kind: "edit", changes: [sidebarChange()] },
        "done",
        900,
      ),
      {
        id: "t1",
        kind: "turn-end",
        outcome: "failed",
        error: "No requests left in this window.",
        limit: { resetsAt: start + 4 * minute },
        time: ago(2 * day),
      },
    ],
    s18: [
      ...exchange("Follow up on the TLS renewal", ago(4 * day + 4 * minute), codex),
      {
        id: "k1",
        kind: "compaction",
        automatic: true,
        status: "failed",
        tokensBefore: 199_100,
        tokensAfter: null,
        error:
          "The agent could not summarise the conversation: it ran out of room to write the summary.",
        time: ago(4 * day),
      },
    ],
    s19: exchange("Prototype the command palette", ago(6 * day + 4 * minute), claude),
    s20: [
      ...exchange("Set up the workspace", ago(12 * day + 4 * minute), claude),
      toolCall(
        "e1",
        ago(12 * day + 1 * minute),
        {
          kind: "edit",
          changes: [
            addedFile("pnpm-lock.yaml", lockfileLines()),
            addedFile("Dockerfile", [
              "FROM node:24-slim",
              "WORKDIR /app",
              "COPY . .",
              "RUN corepack enable && pnpm install --frozen-lockfile",
              'CMD ["pnpm", "dev"]',
            ]),
            addedFile("fixtures/widgets.zorb", [
              "frobnicate the widgets until they gleam",
              "  polish: thrice",
              "  gleam >= 0.9",
            ]),
          ],
        },
        "done",
        2100,
      ),
    ],
    s21: exchange("Rotate the staging keys", ago(8 * day + 4 * minute), codex),
    s22: exchange("Split the auth middleware", ago(15 * day + 4 * minute), codex),
    s23: exchange("Choose the icon set", ago(20 * day + 4 * minute), claude),
    s24: [
      {
        id: "u1",
        kind: "user",
        text: "Try a light theme palette.",
        time: ago(25 * day + 4 * minute),
      },
      {
        id: "t1",
        kind: "turn-end",
        outcome: "failed",
        error: "The model provider returned 529: overloaded.",
        time: ago(25 * day),
      },
    ],
    s25: exchange("Remove the legacy v1 routes", ago(30 * day + 4 * minute), codex),
    s26: exchange("Write the contributing guide", ago(40 * day + 4 * minute), claude),
  };
}

const replies: Record<(typeof scriptedSessions)[number], string> = {
  s07: `The diff view draws every line, so a 20,000-line diff builds 20,000 rows before the first paint. I changed it to draw only the rows near the viewport, with a fixed row height and an overscan of 20 rows above and below.

${fence}ts
export function visibleRows(scrollTop: number, height: number, rowHeight: number, total: number) {
  const overscan = 20;
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(total, Math.ceil((scrollTop + height) / rowHeight) + overscan);
  return { first, last };
}
${fence}

Scrolling a 20,000-line diff now stays at 60 frames per second on the build machine. The first paint dropped from 1.8 seconds to 90 milliseconds. Selection still works across rows that scroll out of view, because the selected text is kept in the model and not read back from the page.

I also added a test that renders a 20,000-line diff and checks that fewer than 100 rows are in the document at once. A second test scrolls to the middle of the diff and checks that the rows drawn there match the lines of the file, so a wrong row height shows up as a failure and not as a blurred screen. Both tests run in under a second.`,
  s08: `Indexing the repository took 41 seconds for 12,480 files. Most of the time went to the vendored folders, which the index now skips.

${fence}sh
whaleshark index --repo . --exclude vendor --exclude node_modules
${fence}

With the folders skipped, a full index takes 6.2 seconds, and an update after a commit takes under 300 milliseconds. Searches return in under 20 milliseconds for every query I tried, including ones that match more than a thousand files.

The token index is 18 MB on disk. It is rebuilt when the tokenizer version changes, so an upgrade never reads an index it does not understand.

Two things are worth a look before this ships. First, files larger than 2 MB are skipped, which leaves out three generated fixtures that people do search for. Second, the index is written to the project folder, so it shows up in the status of every worktree until the ignore file lists it. I added it to the ignore file, and I left the size limit as it is for now.`,
};

/**
  A reply that streams in a few words about every 50ms, for about ten seconds. It is added with
  its first words, so a reply stopped before it starts leaves no empty message.
*/
function replySteps(
  id: string,
  author: { author: string; model: string | null },
  text: string,
  delay: number,
): ScriptStep[] {
  const words = text.match(/\S+\s*|\s+/g) ?? [];
  const per = Math.max(1, Math.floor(words.length / 200));
  const parts: string[] = [];
  for (let index = 0; index < words.length; index += per) {
    parts.push(words.slice(index, index + per).join(""));
  }
  const [first = "", ...rest] = parts;
  return [
    { delay, add: { id, kind: "agent", ...author, text: first, streaming: true } },
    ...rest.map((part) => ({ delay: 50, append: { id, text: part } })),
  ];
}

/** A command whose output grows a line every 100ms for about three seconds, then succeeds. */
function commandSteps(id: string): ScriptStep[] {
  const steps: ScriptStep[] = [
    {
      delay: 300,
      add: runningTool(id, {
        kind: "command",
        command: "pnpm test --filter @whaleshark/web -- diff",
        output: "",
        exitCode: null,
      }),
    },
  ];
  for (let line = 1; line <= 29; line++) {
    steps.push({
      delay: 100,
      append: {
        id,
        text: ` \u001b[32m✓\u001b[39m src/diff/rows.test.ts > row ${line} (${line + 2}ms)\n`,
      },
    });
  }
  steps.push({ delay: 100, tool: { id, status: "done", exitCode: 0 } });
  return steps;
}

/**
  One script for each working session: a command runs with growing output, an edit runs and is
  done, a reply streams in, then the session is done.
*/
export function sampleScripts(): Script[] {
  return scriptedSessions.map((session) => ({
    session,
    steps: [
      // The read the session started with finishes.
      ...(session === "s08"
        ? ([
            { delay: 200, finish: "th1" },
            { delay: 0, tool: { id: "r1", status: "done", duration: 1800 } },
          ] as const)
        : []),
      ...commandSteps("c1"),
      { delay: 300, add: runningTool("e1", scriptedEdit) },
      { delay: 900, tool: { id: "e1", status: "done" } },
      ...(session === "s08"
        ? ([
            {
              delay: 0,
              add: {
                id: "k1",
                kind: "compaction",
                automatic: false,
                status: "done",
                tokensBefore: 22_000,
                tokensAfter: 3_300,
              },
            },
          ] as const)
        : []),
      ...replySteps("a1", session === "s07" ? claude : codex, replies[session], 600),
      { delay: 50, finish: "a1" },
      { delay: 0, state: "done" },
    ],
  }));
}
