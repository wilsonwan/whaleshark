import { inspect } from "node:util";
import { itemContentSchema, type ItemContent } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { GivenSecrets, maxGivenSecrets, secretMark } from "./given-secrets.ts";
import { quote } from "./log.ts";

const value = "tok-wjqzvkxu";
const awkward = 'pa"ss\\wörd-7';

function holding(...values: string[]): GivenSecrets {
  const secrets = new GivenSecrets();
  for (const each of values) secrets.add(1, each);
  return secrets;
}

describe("the count of given secrets", () => {
  test("is kept for each adapter session, and forgetting one leaves the others", () => {
    const secrets = new GivenSecrets();
    secrets.add(1, value);
    secrets.add(1, "second-value");
    secrets.add(2, "third-value");
    expect([secrets.count(1), secrets.count(2), secrets.count(3)]).toEqual([2, 1, 0]);
    secrets.forget(1);
    expect([secrets.count(1), secrets.count(2)]).toEqual([0, 1]);
    expect(secrets.scrub(`${value} second-value third-value`)).toBe(
      `${value} second-value ${secretMark}`,
    );
  });

  test("a forgotten value is no longer scrubbed", () => {
    const secrets = holding(value);
    secrets.forget(1);
    expect(secrets.scrub(`the ${value}`)).toBe(`the ${value}`);
  });

  test("the most a session takes is 8", () => {
    expect(maxGivenSecrets).toBe(8);
  });
});

describe("scrubbing text", () => {
  test("returns the text itself when nothing is held", () => {
    const text = `the ${value} stays`;
    expect(new GivenSecrets().scrub(text)).toBe(text);
  });

  test("returns the text itself when the text holds no value", () => {
    expect(holding(value).scrub("nothing to see")).toBe("nothing to see");
  });

  test("replaces every occurrence, also inside ordinary text", () => {
    expect(holding("cret").scrub("a cret, a secretive cret")).toBe(
      `a ${secretMark}, a se${secretMark}ive ${secretMark}`,
    );
  });

  test("replaces a value as written inside a JSON string", () => {
    const written = JSON.stringify({ text: awkward });
    expect(holding(awkward).scrub(written)).toBe(`{"text":"${secretMark}"}`);
  });

  test("replaces a value as quote writes it into a log line", () => {
    const line = `Peer said ${quote(awkward)}`;
    expect(line).not.toContain(awkward);
    expect(holding(awkward).scrub(line)).toBe(`Peer said "${secretMark}"`);
  });

  test("replaces the value itself in a text that holds both forms", () => {
    const text = `${awkward} and ${JSON.stringify(awkward)}`;
    expect(holding(awkward).scrub(text)).toBe(`${secretMark} and "${secretMark}"`);
  });

  test("takes the leftmost match, and the longest of two that start together", () => {
    expect(holding("abcd", "abcdef").scrub("xabcdefg")).toBe(`x${secretMark}g`);
  });

  test("counts matches that overlap as one, so no end of a value stays, and keeps matches that touch apart", () => {
    expect(holding("abcd").scrub("abcdabcd")).toBe(`${secretMark}${secretMark}`);
    expect(holding("abcdef", "cdefgh").scrub("abcdefgh")).toBe(secretMark);
    expect(holding("aaaa").scrub("xaaaaaay")).toBe(`x${secretMark}y`);
    expect(holding("alpha-1234", "1234-beta").scrub("alpha-1234-beta")).toBe(secretMark);
  });

  test("does not search replaced text again", () => {
    expect(holding("[sec", "cret]!").scrub("[secret]!")).toBe(secretMark);
    expect(holding("ab12", "12cd").scrub("ab12cd")).toBe(secretMark);
  });

  test("is idempotent, and a value inside the mark does not grow it", () => {
    const secrets = holding("cret");
    const once = secrets.scrub("secret");
    expect(once).toBe(`se${secretMark}`);
    expect(secrets.scrub(once)).toBe(once);
    expect(secrets.scrub(secrets.scrub(once))).toBe(once);
    const spanning = holding("t]se");
    expect(spanning.scrub(`${secretMark}se`)).toBe(secretMark);
    expect(spanning.scrub(secretMark)).toBe(secretMark);
  });

  test("replaces a value that holds the mark", () => {
    const holder = `a${secretMark}b`;
    expect(holding(holder).scrub(`x ${holder} y`)).toBe(`x ${secretMark} y`);
  });

  test("handles a large text with many matches", () => {
    const text = `${"filler ".repeat(100_000)}${value}`.repeat(10);
    const scrubbed = holding(value).scrub(text);
    expect(scrubbed).not.toContain(value);
    expect(scrubbed.split(secretMark)).toHaveLength(11);
  });
});

describe("scrubbing an item's content", () => {
  const request: ItemContent = {
    kind: "request",
    request: "3b9e1f4a-0000",
    details: {
      kind: "approval",
      title: `Run ${value}`,
      reason: null,
      subject: { kind: "command", command: `deploy --token ${value}` },
      choices: [
        { id: "allow", label: "Allow", allows: true },
        { id: "deny", label: "Deny", allows: false },
      ],
    },
    outcome: "open",
  };

  test("scrubs every string, deep, in objects and arrays", () => {
    const scrubbed = holding(value).scrubContent(request);
    expect(JSON.stringify(scrubbed)).not.toContain(value);
    expect(scrubbed).toMatchObject({
      details: { title: `Run ${secretMark}`, subject: { command: `deploy --token ${secretMark}` } },
    });
  });

  test("leaves the content as it was given", () => {
    holding(value).scrubContent(request);
    expect(JSON.stringify(request)).toContain(value);
  });

  test("returns the content itself when nothing is held", () => {
    expect(new GivenSecrets().scrubContent(request)).toBe(request);
  });

  test.each(["started", "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K", "session-1", "threads"])(
    "a value such as %s leaves an item about threads readable, and is not in its titles",
    (given) => {
      const thread = {
        id: "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K",
        session: "session-1",
        title: `Rotate ${given} now`,
      };
      const content: ItemContent = { kind: "threads", act: "started", threads: [thread] };
      expect(holding(given).scrubContent(content)).toEqual({
        ...content,
        threads: [{ ...thread, title: `Rotate ${secretMark} now` }],
      });
    },
  );

  test("leaves a key alone", () => {
    const content = { kind: "notice", text: "x", [value]: "y" } as ItemContent;
    expect(Object.keys(holding(value).scrubContent(content))).toContain(value);
  });

  test.each(["tool", "done", "open", "allow", "kind", "added", "failed"])(
    "a value such as %s leaves the kinds, states and ids of the item as they are",
    (given) => {
      const content: ItemContent = {
        kind: "tool",
        tool: {
          kind: "edit",
          changes: [
            {
              change: "added",
              path: `/srv/${given}.txt`,
              binary: false,
              hunks: [
                { oldStart: 0, newStart: 1, lines: [{ kind: "added", text: `a ${given} b` }] },
              ],
              linesOmitted: 0,
            },
          ],
          changesOmitted: 0,
        },
        status: "done",
        duration: 1,
      };
      const scrubbed = holding(given).scrubContent(content);
      expect(itemContentSchema.safeParse(scrubbed).success).toBe(true);
      expect(JSON.stringify(scrubbed)).toContain(`"path":"/srv/${secretMark}.txt"`);
      const approval = holding(given).scrubContent(request);
      expect(itemContentSchema.safeParse(approval).success).toBe(true);
    },
  );
});

describe("the end of a text that could be the start of a value", () => {
  test.each([
    ["the whole text, when it is the start", "tok-wj", 6],
    ["only the longest suffix that is a start", "see tok-wjqz", 8],
    ["nothing, when no suffix is a start", "see tok-wjzz", 0],
    ["nothing, for the whole value", `see ${value}`, 0],
    ["one character", "see t", 1],
    ["nothing, for an empty text", "", 0],
  ])("is %s", (_name, text, held) => {
    expect(holding(value).heldTail(text)).toBe(held);
  });

  test("finds a start that overlaps itself, as the longest suffix", () => {
    expect(holding("aaab").heldTail("xaa")).toBe(2);
    expect(holding("abababc").heldTail("xababab")).toBe(6);
    expect(holding("abababc").heldTail("xabababab")).toBe(6);
  });

  test("covers the value as written inside a JSON string and as quote writes it", () => {
    expect(holding(awkward).heldTail("x pa")).toBe(2);
    expect(holding(awkward).heldTail('x pa\\"ss')).toBe(6);
    expect(holding(awkward).heldTail(`x ${quote(awkward).slice(1, 8)}`)).toBeGreaterThanOrEqual(6);
  });

  test("takes the longest start of any of the values", () => {
    expect(holding(value, "other-value").heldTail("x tok-w oth")).toBe(3);
    expect(holding(value, "other-value").heldTail("x oth tok-w")).toBe(5);
  });

  test("holds nothing when nothing is given or the values were forgotten", () => {
    const secrets = holding(value);
    secrets.forget(1);
    expect(secrets.heldTail("tok-wj")).toBe(0);
    expect(new GivenSecrets().heldTail("tok-wj")).toBe(0);
  });

  test("is left out of the output of a tool, and of no other field", () => {
    const content: ItemContent = {
      kind: "tool",
      tool: {
        kind: "command",
        command: "echo tok-",
        output: "TOKEN=tok-wj",
        outputTruncated: false,
        exitCode: null,
      },
      status: "running",
      duration: null,
    };
    const secrets = holding(value);
    expect(secrets.withheld(content)).toEqual({
      ...content,
      tool: { ...content.tool, output: "TOKEN=" },
    });
    expect((content as { tool: { output: string } }).tool.output).toBe("TOKEN=tok-wj");
  });

  test("is left out of the text of a message or thinking, and of no other field", () => {
    const secrets = holding("Fake agent-0", "model-x1");
    const message: ItemContent = {
      kind: "agent",
      author: "Fake agent",
      model: "model-x",
      text: "from Fake",
      streaming: true,
    };
    expect(secrets.withheld(message)).toEqual({ ...message, text: "from " });
    const thinking: ItemContent = { kind: "thinking", text: "so model-", streaming: true };
    expect(secrets.withheld(thinking)).toEqual({ ...thinking, text: "so " });
  });

  test("returns the content itself when nothing is held, or when it has no text that grows", () => {
    const content: ItemContent = { kind: "notice", text: "tok-wj" };
    expect(new GivenSecrets().withheld(content)).toBe(content);
    expect(holding(value).withheld(content)).toBe(content);
  });
});

describe("what the holder shows", () => {
  test("no value, and no part of it, in JSON, in an inspection or in a larger object", () => {
    const secrets = holding(value, awkward);
    const shown = [
      JSON.stringify(secrets),
      JSON.stringify({ live: { secrets } }),
      inspect(secrets, { depth: 10, showHidden: true }),
      inspect({ live: { secrets } }, { depth: 10, showHidden: true }),
    ].join("\n");
    expect(shown).not.toContain(value);
    expect(shown).not.toContain("wjqzvkxu");
    expect(shown).not.toContain("wörd");
  });
});

test("message checks follow new session values and keep each direction separate", () => {
  const secrets = holding();
  const left = secrets.messageChecks([value]);
  const right = secrets.messageChecks([value]);
  const first = left();
  expect(first("prefix " + value.slice(0, 4))).toBe(false);
  expect(first("other")).toBe(false);
  expect(right()(value.slice(4))).toBe(false);
  expect(left()(value.slice(4, 7))).toBe(false);
  expect(left()(value.slice(7) + " suffix")).toBe(true);
  secrets.add(1, awkward);
  expect(right()(awkward)).toBe(true);
  secrets.forget(1);
  expect(right()(awkward)).toBe(false);
});

test("adjacent fragments in the same message are checked before delivery", () => {
  const check = holding(value).messageChecks([])();
  expect(check(value.slice(0, 6))).toBe(false);
  expect(check(value.slice(6))).toBe(true);
});

test("a text that was cut already keeps no start of a value before its ellipsis", () => {
  const secrets = holding(value);
  expect(secrets.scrubCut(`Use ${value.slice(0, 7)}…`)).toBe("Use …");
  expect(secrets.scrubCut(`Use ${value} now…`)).toBe(`Use ${secretMark} now…`);
  expect(secrets.scrubCut(`Use ${value}`)).toBe(`Use ${secretMark}`);
  expect(secrets.scrubCut("Read the code…")).toBe("Read the code…");
});

describe("a value on several lines of a diff", () => {
  const spread = "-----BEGIN KEY-----\nabc\nMIIEpAIBAAKCAQEA\n-----END KEY-----";
  const [begin, short, middle, end] = spread.split("\n") as [string, string, string, string];
  type Row = [kind: "context" | "added" | "removed", text: string];
  const texts = (secrets: GivenSecrets, rows: Row[]) => {
    const lines = rows.map(([kind, text]) => ({ kind, text }));
    const content = (each: typeof lines): ItemContent => ({
      kind: "tool",
      tool: {
        kind: "edit",
        changes: [
          {
            path: "key.pem",
            change: "modified",
            binary: false,
            linesOmitted: 0,
            hunks: [{ oldStart: 1, newStart: 1, lines: each }],
          },
        ],
        changesOmitted: 0,
      },
      status: "done",
      duration: null,
    });
    const once = secrets.scrubContent(content(lines));
    expect(secrets.scrubContent(once)).toEqual(once);
    if (once.kind !== "tool" || once.tool.kind !== "edit") throw new Error("Expected an edit");
    const shown = once.tool.changes[0]?.hunks?.[0]?.lines ?? [];
    expect(shown.map((line) => line.kind)).toEqual(rows.map(([kind]) => kind));
    return shown.map((line) => line.text);
  };

  test("is replaced line by line in the old and in the new text", () => {
    const rows: Row[] = [
      ["context", "}"],
      ["removed", begin],
      ["added", "new"],
      ["removed", short],
      ["removed", middle],
      ["removed", end + "\r"],
      ["context", "after"],
    ];
    expect(texts(holding(spread), rows)).toEqual([
      "}",
      secretMark,
      "new",
      secretMark,
      secretMark,
      secretMark,
      "after",
    ]);
  });

  test("is replaced where a hunk starts or ends inside it, unless the part is short", () => {
    const secrets = holding(spread);
    expect(
      texts(secrets, [
        ["context", end],
        ["added", "x"],
        ["context", begin],
      ]),
    ).toEqual([secretMark, "x", secretMark]);
    expect(
      texts(holding("a long first line\n}"), [
        ["context", "}"],
        ["added", "x"],
      ]),
    ).toEqual(["}", "x"]);
  });

  test("leaves every other line as it is, and so does a value on one line", () => {
    const rows: Row[] = [
      ["context", "a\r"],
      ["removed", ""],
      ["added", "abc"],
      ["context", ""],
    ];
    const plain = rows.map(([, text]) => text);
    expect(texts(holding(spread), rows)).toEqual(plain);
    expect(texts(holding(value), rows)).toEqual(plain);
    expect(
      texts(holding(value, spread), [
        ["added", `x ${value}`],
        ["removed", value],
      ]),
    ).toEqual([`x ${secretMark}`, secretMark]);
  });
});
