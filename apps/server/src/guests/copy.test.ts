import { sessionMoveItems, sessionMoveItemSchema } from "@whaleshark/protocol";
import { itemContentSchema, type ItemContent, type TimelineItem } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { GivenSecrets } from "../given-secrets.ts";
import { decisions, GuestCopy, inPieces, shownItem } from "./copy.ts";
import { Hider, settled } from "./hide.ts";
import { withoutPlaces, type Surroundings } from "./places.ts";
import {
  controlFrame,
  maxCopyBytes,
  maxCopyItems,
  maxItemText,
  maxOrderBytes,
} from "./program/wire.ts";
import { shownPath } from "./steps.ts";

const around: Surroundings = {
  folders: ["/home/robin/work/kite-wt/one", "/home/robin/work/kite"],
  home: "/home/robin",
};
const plain = { hide: (text: string) => text };

let count = 0;
function item(content: ItemContent, seq = ++count): TimelineItem {
  return { id: `item-${seq}`, seq, rev: seq, time: 1, ...content } as TimelineItem;
}

const agent = (text: string, streaming = false): ItemContent => ({
  kind: "agent",
  author: "Otter",
  model: "model-9",
  text,
  streaming,
});
const tool = (tool: object, status = "done") =>
  ({ kind: "tool", tool, status, duration: null }) as ItemContent;
const edit = (...paths: string[]) =>
  tool({
    kind: "edit",
    changes: paths.map((path) => ({ path, change: "change", hunks: [], hunksOmitted: 0 })),
    changesOmitted: 0,
  });

const shown = (content: ItemContent) => shownItem(item(content), around, plain);

test("every kind of item that a session can hold has a decision", () => {
  const kinds = itemContentSchema._zod.propValues.kind;
  expect(kinds?.size).toBeGreaterThan(8);
  expect(new Set(Object.keys(decisions))).toEqual(kinds);
});

test("an item of a kind that nobody decided on is left out", () => {
  const hologram = { ...item(agent("a hologram")), kind: "hologram" } as unknown as TimelineItem;
  expect(shownItem(hologram, around, plain)).toBeUndefined();
  for (const kind of ["constructor", "toString", "__proto__"])
    expect(shownItem({ ...hologram, kind } as never, around, plain)).toBeUndefined();
  const copy = new GuestCopy({ around: () => around, hider: plain, after: 0 });
  expect(copy.take([hologram]).items).toEqual([]);
});

test("only what is named reaches the copy", () => {
  const secrets = {
    user: [
      { kind: "user", text: "", attachments: [{ id: "a", name: "salary.png" }] },
      { kind: "user", text: "Task", from: { session: "s", title: "Other session" } },
      { kind: "user", text: "The job ended", automatic: "job-ended" },
    ],
    thinking: [{ kind: "thinking", text: "I wonder", streaming: false }],
    notice: [{ kind: "notice", text: "Switched to a dearer model" }],
    threads: [
      {
        kind: "threads",
        act: "started",
        threads: [{ id: "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K", session: "s", title: "Negotiate the price" }],
      },
    ],
  };
  for (const content of Object.values(secrets).flat())
    expect(shown(content as unknown as ItemContent)).toBeUndefined();
  expect(shown({ kind: "user", text: "Hello" })).toEqual({
    kind: "person",
    text: "Hello",
    state: "done",
  });
  expect(shown(agent("**Hi**"))).toEqual({ kind: "answer", text: "**Hi**", state: "done" });
});

test("a step is one line in fixed words, with no command, output, query, address or name in it", () => {
  const told: [ItemContent, string][] = [
    [
      tool({
        kind: "command",
        command: "cat hidden",
        output: "hidden",
        outputTruncated: false,
        exitCode: 1,
      }),
      "Ran a command",
    ],
    [
      tool({ kind: "search", query: "hidden", path: "hidden", results: 2, output: "hidden" }),
      "Searched the folder",
    ],
    [tool({ kind: "fetch", url: "https://hidden.example", output: "hidden" }), "Read a web page"],
    [
      tool({ kind: "other", name: "hidden", summary: "hidden", input: "hidden", output: "hidden" }),
      "Used a tool",
    ],
    [tool({ kind: "command", command: "hidden", output: null }, "running"), "Running a command"],
    [
      tool({ kind: "command", command: "hidden", output: null }, "failed"),
      "Ran a command and it failed",
    ],
    [
      tool({ kind: "command", command: "hidden", output: null }, "declined"),
      "Ran a command, which was not allowed",
    ],
    [
      {
        kind: "subagent",
        name: "hidden",
        description: "hidden",
        status: "failed",
        progress: null,
        result: "hidden",
        resultCut: false,
        error: "hidden",
        duration: 1,
        depth: 1,
      },
      "Ran a subagent and it failed",
    ],
    [
      { kind: "turn-end", outcome: "failed", error: "hidden" },
      "The agent stopped because something failed",
    ],
    [
      {
        kind: "request",
        request: "hidden",
        details: {
          kind: "approval",
          title: "hidden",
          subject: { kind: "command", command: "hidden" },
          choices: [],
        },
        outcome: "open",
      } as unknown as ItemContent,
      "Waiting for the owner",
    ],
  ];
  for (const [content, text] of told) expect(shown(content)?.text).toBe(text);
});

test("a file is named only when it is inside the project and does not look like it holds a secret", () => {
  const named: [ItemContent, string][] = [
    [edit("src/kite.ts"), "Edited src/kite.ts"],
    [edit("/home/robin/work/kite/src/kite.ts"), "Edited src/kite.ts"],
    [edit("/home/robin/work/kite-wt/one/src/kite.ts"), "Edited src/kite.ts"],
    [edit("a.ts", "b.ts"), "Edited 2 files"],
    [edit("/home/robin/diary.txt"), "Edited a file"],
    [edit("../diary.txt"), "Edited a file"],
    [edit("src/../../diary.txt"), "Edited a file"],
    [edit("/home/robin/work/kite-private/plan.md"), "Edited a file"],
    [tool({ kind: "read", path: "/etc/hosts", lines: null }), "Read a file"],
    [tool({ kind: "read", path: "docs/a.md", lines: null }), "Read docs/a.md"],
    [edit("~/Clients/acme.txt"), "Edited a file"],
    [edit("$HOME/Clients/acme.txt"), "Edited a file"],
    [edit("C:\\Users\\robin\\acme.txt"), "Edited a file"],
    [edit("Clients\\acme.txt"), "Edited a file"],
    [edit("file:/home/robin/acme.txt"), "Edited a file"],
    [edit("src/‮gnp.ts"), "Edited a file"],
    [edit("a\nThis link has ended.ts"), "Edited a file"],
  ];
  for (const [content, text] of named) expect(shown(content)?.text).toBe(text);
  for (const path of [
    ".env",
    ".env.local",
    "config/prod.env",
    "deploy/id_ed25519",
    "deploy/id_rsa.pub",
    "keys/server.pem",
    "app/credentials.json",
    "secrets/list.txt",
    ".npmrc",
    ".netrc",
    ".aws/config",
    ".ssh/known_hosts",
    "token.txt",
    "src/api_key.ts",
    "passwords.csv",
    "android/release.jks",
  ])
    expect({ path, shown: shownPath(path, around.folders) }).toEqual({ path, shown: undefined });
  for (const path of ["src/tokenizer.ts", "src/keyboard.tsx", "environment.ts", "certain.md"])
    expect(shownPath(path, around.folders)).toBe(path);
});

test("the text says nothing of where the project or anything else of the person is", () => {
  expect(
    withoutPlaces(
      "I read /home/robin/work/kite/src/a.ts, /home/robin/work/kite and `/home/robin/.config/x y`, not `/etc/hosts`.",
      around,
    ),
  ).toBe("I read src/a.ts, . and `[a path]`, not `/etc/hosts`.");
  expect(withoutPlaces("In (/home/robin/other/plan.md)", around)).toBe("In ([a path])");
});

test.each([
  ["Open /home/robin/My Clients/Acme Ltd/plan.md now\nNext", "Open [a path]\nNext"],
  ['Open "/home/robin/My Clients/plan.md" now', 'Open "[a path]" now'],
  ["Open '/home/robin/Kim's plan.md' now", "Open '[a path]' now"],
  ["See [it](/home/robin/plan (last).md) now", "See [it]([a path]) now"],
  ["Open `~/Clients/Acme Ltd.txt` now", "Open `[a path]` now"],
  ["Open `~sam/plan.md` now", "Open `[a path]` now"],
  ["Open `$HOME/plan.md` and `${HOME}/b`", "Open `[a path]` and `[a path]`"],
  ["Open `/home/robinson/a` now", "Open `[a path]` now"],
  ["Open `C:\\Users\\Kim Lee\\plan.md` now", "Open `[a path]` now"],
  ["Open `/run/media/robin/My disk/a` now", "Open `[a path]` now"],
  ["Open `/home/robin/work/other plan/a` now", "Open `[a path]` now"],
  ["Run `cd ~/kite` first. Then press Start", "Run `cd [a path]` first. Then press Start"],
  ["`a` then `GET /media/logo.png` too", "`a` then `GET [a path]` too"],
  ['Say "open /srv/My disk/a" and go', 'Say "open [a path]" and go'],
  ["`cat (~/a b/c` and `ls ~/d e` go", "`cat ([a path]` and `ls [a path]` go"],
  ["`a` ~/My Clients/b `c`", "`a` [a path]"],
  ["An open ` mark\n~/My Clients/b then", "An open ` mark\n[a path]"],
  ["Open <file:///Users/kim/a b> now", "Open <[a path]> now"],
])("a path with spaces or of another sort is left out whole: %s", (text, clean) => {
  expect(withoutPlaces(text, around)).toBe(clean);
});

test("what only looks like a path of a person stays", () => {
  for (const text of [
    "About ~20/month, see https://example.com/home/page and src/home/a.ts",
    "~~a/b~~ and ./media/a.png",
  ])
    expect(withoutPlaces(text, around)).toBe(text);
});

const token = "T".repeat(43);
const hider = new Hider({
  clock: { now: () => 1 },
  known: () => ["correct-horse-battery"],
  given: (text) => text.replaceAll("given-to-an-agent", "[secret]"),
  isToken: (text) => text === token,
});

test.each([
  ["a value handed to an agent", "given-to-an-agent"],
  ["a value that the server keeps", "correct-horse-battery"],
  ["a token of the server's own tools", token],
  ["a key of an AI service", `sk-ant-${"x1".repeat(20)}`],
  ["a token of a forge", `ghp_${"a1B2".repeat(9)}`],
  ["a key of a cloud", "AKIAABCDEFGHIJKLMNOP"],
  ["a signed web token", `eyJ${"a".repeat(20)}.eyJ${"b".repeat(20)}.${"c".repeat(43)}`],
])("%s is hidden", (_name, secret) => {
  for (const text of [`It is ${secret}.`, `\`${secret}\``, `a\n${secret}\nb`]) {
    expect(hider.hide(text)).not.toContain(secret);
    expect(hider.hide(text)).toContain("[secret]");
  }
});

test("a private key, a password in an address and a header are hidden, and what is around stays", () => {
  const key =
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNz\nAAAA\n-----END OPENSSH PRIVATE KEY-----";
  expect(hider.hide(`Before\n${key}\nafter`)).toBe("Before\n[secret]\nafter");
  expect(hider.hide("Before\n-----BEGIN PRIVATE KEY-----\nMIIE")).toBe("Before\n[secret]");
  expect(hider.hide("postgres://robin:hunter22@db.example/kite")).toBe(
    "postgres://robin:[secret]@db.example/kite",
  );
  expect(hider.hide("Authorization: Bearer abcdefghijklmnop1234")).toBe(
    "Authorization: Bearer [secret]",
  );
  expect(hider.hide("DB_PASSWORD=hunter22 next")).toBe("DB_PASSWORD=[secret] next");
  expect(hider.hide("See https://example.com/a?b=c and src/token.ts.")).toBe(
    "See https://example.com/a?b=c and src/token.ts.",
  );
});

test("hiding takes no more than a moment for a hostile text", () => {
  const start = performance.now();
  for (const text of [
    "-----BEGIN ".repeat(6000),
    "a://".repeat(16_000),
    "A_SECRET_".repeat(7000),
    "eyJ".repeat(20_000),
    "x".repeat(64_000),
    "ghp_".repeat(16_000),
  ])
    hider.hide(text);
  expect(performance.now() - start).toBeLessThan(3000);
});

test("a word that still grows waits, because it may turn out to be a secret", () => {
  expect(settled("The key is sk-ant-ab")).toBe("The key is ");
  expect(settled("Done. ")).toBe("Done. ");
  const copy = new GuestCopy({ around: () => around, hider, after: 0 });
  const seen: string[] = [];
  const secret = `sk-ant-${"x1".repeat(20)}`;
  const whole = `The key is ${secret} and that is it.`;
  for (let end = 1; end <= whole.length; end++) {
    const change = copy.take([item(agent(whole.slice(0, end), true), 5)]);
    seen.push(...change.items.map(({ text }) => text));
  }
  expect(seen.join("\n")).not.toContain("sk-ant");
  expect(copy.take([item(agent(whole), 5)]).items[0]?.text).toBe(
    "The key is [secret] and that is it.",
  );
});

test("a secret with spaces or other letters, and a folder with one, never show while they grow", () => {
  const values = ["correct horse battery staple", "pässwörd ünd mehr", "鍵 と 錠"];
  const spaced = { folders: ["/work/my kite"], home: "/people/Kim Lee" };
  for (const known of [true, false]) {
    const held = new GivenSecrets();
    held.addVariables(0, values);
    const wide = new Hider({
      clock: { now: () => 1 },
      known: () => (known ? values : []),
      given: (text, options) => (known ? text : held.scrub(text, options)),
      isToken: () => false,
    });
    for (const secret of [...values, "/work/my kite", "/people/Kim Lee/a b"]) {
      const whole = `It is ${secret}`;
      for (let end = 1; end < whole.length; end++) {
        const text = shownItem(item(agent(whole.slice(0, end), true)), spaced, wide)?.text ?? "";
        expect({ end, text: text.replace(/\[a path\]|\[secret\]|\./g, "").trim() }).toEqual({
          end,
          text: end < 3 ? "" : end < 6 ? "It" : "It is",
        });
      }
    }
  }
});

test("a secret on the cut of a very long answer is left out", () => {
  const secret = `sk-ant-${"x1".repeat(20)}`;
  for (const before of [20, 4096 + 20]) {
    const text = `${"a ".repeat(maxItemText / 2 + 2048).slice(0, maxItemText + 4096 - before)} ${secret}`;
    const seen = shownItem(item(agent(text + " b".repeat(9000))), around, hider);
    expect(seen?.cut).toBe(true);
    expect(seen?.text).not.toContain("sk-ant");
  }
});

test.each([
  ["one unbroken run", "x/".repeat(500_000)],
  ["one unbroken run that then ends", `${"x/".repeat(500_000)} `],
  ["runs that nearly fill it", `${"y".repeat(9000)}é`.repeat(110)],
  ["spaces", " ".repeat(1_000_000)],
  ["starts of tokens", "-eyJaaaaaaaaaaaaa".repeat(60_000)],
  ["starts of addresses", "a://b:c ".repeat(125_000)],
  ["starts of names", "TOKEN ".repeat(170_000)],
  ["starts of paths", "(/home/ ~/ ".repeat(90_000)],
  ["quoted paths", "`~/a` ".repeat(170_000)],
  ["paths in code", "`a ~/a` ".repeat(120_000)],
  ["keys", "-----BEGIN PRIVATE KEY-----".repeat(37_000)],
])("1 MB of %s holds the server up for no more than a moment", (_name, text) => {
  const start = performance.now();
  hider.hide(text, { grows: true });
  settled(text);
  withoutPlaces(text, around);
  shownItem(item(agent(text, true)), around, hider);
  expect(performance.now() - start).toBeLessThan(1000);
});

test("a link from now on holds nothing from before, also when that changes later", () => {
  const copy = new GuestCopy({ around: () => around, hider: plain, after: 10 });
  expect(copy.take([item(agent("before"), 9), item(agent("the last before"), 10)]).items).toEqual(
    [],
  );
  expect(copy.take([item(agent("before, and changed now"), 9)]).items).toEqual([]);
  expect(copy.take([item(agent("after"), 11)]).items.map(({ text }) => text)).toEqual(["after"]);
  expect(copy.all.items).toHaveLength(1);
});

test("the copy stays small and forgets its oldest items", () => {
  const copy = new GuestCopy({ around: () => around, hider: plain, after: 0 });
  const many = Array.from({ length: maxCopyItems + 5 }, (_, index) =>
    item(agent(`${index}`), index + 1),
  );
  const { items, first } = copy.take(many);
  expect(items).toHaveLength(maxCopyItems);
  expect(first).toBe(6);
  expect(copy.take([item(agent("changed"), 2)]).items).toEqual([]);
  const long = new GuestCopy({ around: () => around, hider: plain, after: 0 });
  long.take(Array.from({ length: 60 }, (_, index) => item(agent("é".repeat(40_000)), index + 1)));
  const bytes = long.all.items.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0);
  expect(bytes).toBeLessThanOrEqual(maxCopyBytes);
  expect(long.all.items.length).toBeGreaterThan(20);
  for (const piece of inPieces(long.all))
    expect(
      controlFrame({ kind: "items", link: "AAAAAAAAAAAAAAAA", ...piece }).length,
    ).toBeLessThanOrEqual(maxOrderBytes);
});

test("a very long answer is cut and says so", () => {
  const cut = shown(agent("a".repeat(maxItemText + 1)));
  expect(cut?.text).toHaveLength(maxItemText);
  expect(cut?.cut).toBe(true);
});

test("characters that turn text around or cannot be seen are left out", () => {
  expect(shown(agent("a\u202Eb\u0007c\nd\te"))?.text).toBe("abc\nd\te");
});

test("neither move line is shown to a guest", () => {
  for (const line of sessionMoveItems)
    expect(shown(sessionMoveItemSchema.parse(line))).toBeUndefined();
});
