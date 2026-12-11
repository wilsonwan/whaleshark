import type { ItemDraft, Script, ScriptStep } from "./mock";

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
/** The sessions that play a script after start. */
export const scriptedSessions = ["s07", "s08"] as const;

const fence = "```";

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
  for (let index = 0; index < count; index++) {
    // Two items every eight hours, ending a day before start: over 400 days.
    const time = start - day - (count - index) * 4 * hour;
    const round = Math.floor(index / 2) + 1;
    items.push(
      index % 2 === 0
        ? {
            id: `m${index}`,
            kind: "user",
            text: `Check the memory limit of container ${round}.\nIt was restarted overnight.`,
            time,
          }
        : {
            id: `m${index}`,
            kind: "agent",
            ...(round % 3 === 0 ? claude : codex),
            text: `Container ${round} peaks at ${200 + (round % 50) * 7} MiB under load, against a limit of 512 MiB. The restart came from a node drain, not from the limit. I left the limit as it is.`,
            streaming: false,
            time,
          },
    );
  }
  return items;
}

/** Every session's timeline. Sessions not listed here have none. */
export function sampleTimelines(start: number): Record<string, ItemDraft[]> {
  const ago = (time: number) => start - time;
  return {
    s01: [
      {
        id: "u1",
        kind: "user",
        text: "Make the SSH tunnel reconnect with exponential backoff and release stale forwarded ports before rebinding. Verify with the ssh package test suite on `build-linux`.",
        time: ago(14 * minute),
      },
      {
        id: "a1",
        kind: "agent",
        ...claude,
        text: `I found two causes in the tunnel lifecycle: dropped keepalives leave the local forward socket bound, and retry delays stayed fixed at 2s. I updated \`tunnel.ts\` and \`ports.ts\` to drain active listeners before reconnecting with jittered backoff.

${fence}ts
await this.ports.releaseStale(port);
await this.connectWithBackoff({ minMs: 500, maxMs: 30_000 });
${fence}

All 14 tests pass on \`build-linux\`. Next I need to restart the user tunnel service to test recovery from a real dropped socket.`,
        streaming: false,
        time: ago(11 * minute),
      },
    ],
    s02: exchange("Fix the rate-limit retry headers", ago(21 * minute), codex),
    s03: exchange("Sign the release builds", ago(41 * minute), claude),
    s04: exchange("Run the vendored migration scripts", ago(56 * minute), codex),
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
    ],
    s06: exchange("Update the OpenAPI spec", ago(3 * hour + 5 * minute), codex),
    s11: [],
    s07: [
      {
        id: "u1",
        kind: "user",
        text: "Add virtualised scrolling to the diff view, so a 20,000-line diff scrolls smoothly.",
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
      {
        id: "t1",
        kind: "turn-end",
        outcome: "failed",
        error: "The agent process exited with code 137: it ran out of memory.",
        time: ago(22 * minute),
      },
    ],
    s12: [
      {
        id: "u1",
        kind: "user",
        text: "Find out why the terminal worker drops output after a long build.",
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
      { id: "t1", kind: "turn-end", outcome: "stopped", time: ago(2 * hour) },
    ],
    s13: exchange("Tune the CI cache keys", ago(5 * hour + 3 * minute), claude),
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
    s16: exchange("Trace the slow health checks", ago(9 * day + 4 * minute), codex),
    s17: exchange("Profile the sidebar render", ago(2 * day + 4 * minute), claude),
    s18: exchange("Follow up on the TLS renewal", ago(4 * day + 4 * minute), codex),
    s19: exchange("Prototype the command palette", ago(6 * day + 4 * minute), claude),
    s20: exchange("Set up the workspace", ago(12 * day + 4 * minute), claude),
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

/** Splits a reply into steps of a few words, about every 50ms, for about ten seconds. */
function streamSteps(id: string, text: string): ScriptStep[] {
  const words = text.match(/\S+\s*|\s+/g) ?? [];
  const per = Math.max(1, Math.floor(words.length / 200));
  const steps: ScriptStep[] = [];
  for (let index = 0; index < words.length; index += per) {
    steps.push({ delay: 50, append: { id, text: words.slice(index, index + per).join("") } });
  }
  return steps;
}

/** One script for each working session: a reply streams in, then the session is done. */
export function sampleScripts(): Script[] {
  return scriptedSessions.map((session) => ({
    session,
    steps: [
      {
        delay: 600,
        add: {
          id: "a1",
          kind: "agent",
          ...(session === "s07" ? claude : codex),
          text: "",
          streaming: true,
        },
      },
      ...streamSteps("a1", replies[session]),
      { delay: 50, finish: "a1" },
      { delay: 0, state: "done" },
    ],
  }));
}
