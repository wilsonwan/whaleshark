import { maxItemBytes, timelineItemSchema, type ItemContent } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { GivenSecrets, secretMark } from "./given-secrets.ts";
import { keepEnd, maxContentBytes } from "./item-size.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase } from "./test-connection.ts";
import { TestClock } from "./test-sessions.ts";
import { largeItemIntervalMs, Timeline } from "./timeline.ts";

const value = "tok-4f9a2c7e";

function setup(given: readonly string[] = [value]) {
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/srv/api')").run();
  db.prepare(
    "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES ('s', 'p', 'test', '', 'idle', 1, 1, 0)",
  ).run();
  const secrets = new GivenSecrets();
  for (const each of given) secrets.add(1, each);
  const clock = new TestClock();
  const published: string[] = [];
  const timeline = new Timeline({
    sessionId: "s",
    store: new SessionStore(db),
    clock,
    seq: 0,
    save: () => {},
    fail: (error) => {
      throw error;
    },
    publish: (batch) => published.push(...batch.versions.map((version) => version.body)),
    scrub: (content) => secrets.scrubContent(content),
    withhold: (content) => secrets.withheld(content),
  });
  const now = () => clock.now();
  const stored = () =>
    db
      .prepare("SELECT body FROM timeline_items ORDER BY seq")
      .all()
      .map((row) => String(row.body));
  const parsed = () => stored().map((body) => JSON.parse(body) as ItemContent & { id: string });
  return { db, secrets, clock, timeline, now, published, stored, parsed };
}

const agentText = (text: string): ItemContent => ({
  kind: "agent",
  author: "Fake agent",
  model: null,
  text,
  streaming: true,
});

const toolOutput = (output: string | null): ItemContent => ({
  kind: "tool",
  tool: { kind: "command", command: "env", output, outputTruncated: false, exitCode: null },
  status: "running",
  duration: null,
});

function everythingHeld(fixture: ReturnType<typeof setup>): string {
  return [...fixture.stored(), ...fixture.published].join("\n");
}

describe("what the timeline stores and publishes", () => {
  test("a given value is replaced in every way an item reaches the timeline", () => {
    const fixture = setup();
    const { timeline, now } = fixture;
    timeline.commit(() => timeline.addUser(`my token is ${value}`, now()));
    timeline.commit(() => timeline.addNow("n1", { kind: "notice", text: `see ${value}` }, now()));
    timeline.add("a", agentText(`I used ${value}`), now());
    timeline.add("t", toolOutput(`TOKEN=${value}`), now());
    timeline.append("t", ` and ${value}`, now());
    timeline.change("a", agentText(`I used ${value} twice: ${value}`), now());
    timeline.commit(() => {
      timeline.settle(now(), { kind: "turn-end", outcome: "failed", error: `died on ${value}` });
    });
    timeline.commit(() =>
      timeline.rewrite({ id: "n1", seq: 2, time: now() }, { kind: "notice", text: value }, now()),
    );
    const held = everythingHeld(fixture);
    expect(held).not.toContain(value);
    expect(held).toContain(secretMark);
    expect(fixture.parsed().map((item) => item.kind)).toEqual([
      "user",
      "notice",
      "agent",
      "tool",
      "turn-end",
    ]);
  });

  test("a value split across two appended pieces is found, in one batch and across two", () => {
    for (const flushBetween of [false, true]) {
      const fixture = setup();
      const { timeline, now } = fixture;
      timeline.add("a", agentText("The token is tok-4"), now());
      if (flushBetween) timeline.flush();
      timeline.append("a", "f9a2c7e, thanks", now());
      timeline.add("t", toolOutput("tok-"), now());
      if (flushBetween) timeline.flush();
      timeline.append("t", "4f9a2c7e", now());
      timeline.commit(() => timeline.settle(now(), undefined));
      const last = fixture.parsed();
      expect(JSON.stringify(last)).not.toContain(value);
      expect(last[0]).toMatchObject({ text: `The token is ${secretMark}, thanks` });
      expect(last[1]).toMatchObject({ tool: { output: secretMark } });
    }
  });

  test("an item that grows after the value was given is scrubbed in its later versions", () => {
    const fixture = setup([]);
    const { timeline, now, secrets } = fixture;
    timeline.add("t", toolOutput("starting\n"), now());
    timeline.flush();
    secrets.add(1, value);
    timeline.append("t", `TOKEN=${value}\n`, now());
    timeline.flush();
    timeline.append("t", `again ${value}\n`, now());
    timeline.flush();
    expect(fixture.published).toHaveLength(3);
    expect(fixture.published.slice(1).join("\n")).not.toContain(value);
    expect(fixture.parsed()[0]).toMatchObject({
      tool: { output: `starting\nTOKEN=${secretMark}\nagain ${secretMark}\n` },
    });
  });

  test("the JSON-escaped form of a value is replaced too", () => {
    const awkward = 'pa"ss\\wörd-7';
    const fixture = setup([awkward]);
    const { timeline, now } = fixture;
    timeline.add("t", toolOutput(JSON.stringify({ password: awkward })), now());
    timeline.add("a", agentText(`the password is ${awkward}`), now());
    timeline.commit(() => timeline.settle(now(), undefined));
    const items = fixture.parsed();
    expect(items[0]).toMatchObject({ tool: { output: `{"password":"${secretMark}"}` } });
    expect(items[1]).toMatchObject({ text: `the password is ${secretMark}` });
    expect(everythingHeld(fixture)).not.toContain("wörd");
    expect(everythingHeld(fixture)).not.toContain("ss\\\\w");
  });

  test("a value that is part of ordinary text is replaced there too, and again at each batch", () => {
    const fixture = setup(["cret"]);
    const { timeline, now } = fixture;
    timeline.add("a", agentText("secret"), now());
    for (const piece of [" one", " two", " three"]) {
      timeline.append("a", piece, now());
      timeline.flush();
    }
    expect(fixture.parsed()[0]).toMatchObject({ text: `se${secretMark} one two three` });
    expect(fixture.published.at(-1)).toContain(`se${secretMark} one two three`);
  });

  test("with nothing given, an item is stored as it was reported", () => {
    const fixture = setup([]);
    const { timeline, now } = fixture;
    timeline.add("a", agentText(`I used ${value}`), now());
    timeline.commit(() => timeline.settle(now(), undefined));
    expect(fixture.parsed()[0]).toMatchObject({ text: `I used ${value}` });
  });

  test("a message that goes on from earlier items takes the whole text scrubbed, and joins on", () => {
    const fixture = setup();
    const { timeline, now } = fixture;
    const filler = "x".repeat(1_100_000);
    timeline.add("a", agentText(`${value} ${filler}`), now());
    timeline.flush();
    const whole = `${value} ${filler} and ${value} again`;
    expect(timeline.change("a", agentText(whole), now())).toBeUndefined();
    timeline.commit(() => timeline.settle(now(), undefined));
    const text = fixture
      .parsed()
      .map((item) => (item.kind === "agent" ? item.text : ""))
      .join("");
    expect(fixture.parsed().length).toBeGreaterThan(1);
    expect(text).toBe(`${secretMark} ${filler} and ${secretMark} again`);
  });

  test("a tool's output cut for its length is scrubbed first, so no part of a value is left", () => {
    const long = "q9".repeat(200);
    const fixture = setup([long]);
    const { timeline, now } = fixture;
    const output = `${"a".repeat(maxContentBytes + 10)}${long}${"b".repeat(maxContentBytes - 300)}`;
    expect(keepEnd(output, maxContentBytes)).toContain("q9".repeat(100));
    timeline.add("t", toolOutput(null), now());
    timeline.append("t", output, now());
    timeline.commit(() => timeline.settle(now(), undefined));
    const [item] = fixture.parsed();
    if (item?.kind !== "tool" || !("output" in item.tool)) throw new Error("expected output");
    expect(item.tool.outputTruncated).toBe(true);
    expect(item.tool.output).not.toContain("q9q9");
    expect(everythingHeld(fixture)).not.toContain("q9q9");
  });
});

function texts(fixture: ReturnType<typeof setup>): string[] {
  return fixture.published.map((body) => {
    const item = JSON.parse(body) as ItemContent;
    if (item.kind === "agent" || item.kind === "thinking") return item.text;
    if (item.kind === "tool" && "output" in item.tool) return item.tool.output ?? "";
    return "";
  });
}

function endsWithStart(text: string, given: string): boolean {
  for (let length = given.length - 1; length >= 2; length--) {
    if (text.endsWith(given.slice(0, length))) return true;
  }
  return false;
}

describe("a version of an item that is still growing", () => {
  test("holds back the start of a value that the next piece completes", () => {
    const fixture = setup();
    const { timeline, now } = fixture;
    timeline.add("a", agentText("The token is tok-4f9a"), now());
    timeline.flush();
    expect(fixture.parsed()[0]).toMatchObject({ author: "Fake agent", text: "The token is " });
    timeline.append("a", "2c7e, thanks", now());
    timeline.commit(() => timeline.settle(now(), undefined));
    expect(texts(fixture)).toEqual(["The token is ", `The token is ${secretMark}, thanks`]);
    for (const text of texts(fixture)) expect(endsWithStart(text, value)).toBe(false);
    expect(fixture.parsed()[0]).toMatchObject({ text: `The token is ${secretMark}, thanks` });
  });

  test("does the same for a tool's output", () => {
    const fixture = setup();
    const { timeline, now } = fixture;
    timeline.add("t", toolOutput("TOKEN=tok-4f9a"), now());
    timeline.flush();
    expect(texts(fixture)).toEqual(["TOKEN="]);
    timeline.append("t", "2c7e\n", now());
    timeline.commit(() => timeline.settle(now(), undefined));
    expect(fixture.parsed()[0]).toMatchObject({ tool: { output: `TOKEN=${secretMark}\n` } });
  });

  test("shows a held tail whole in the next version when it turns out not to be a value", () => {
    const fixture = setup();
    const { timeline, now } = fixture;
    timeline.add("a", agentText("see tok-4f"), now());
    timeline.flush();
    timeline.append("a", "zz", now());
    timeline.flush();
    expect(texts(fixture)).toEqual(["see ", "see tok-4fzz"]);
  });

  test("shows a held tail in the last version of the item, when it stops streaming", () => {
    const fixture = setup();
    const { timeline, now } = fixture;
    timeline.add("a", agentText("a tok-4f"), now());
    timeline.add("b", agentText("b tok-4f"), now());
    timeline.flush();
    expect(texts(fixture)).toEqual(["a ", "b "]);
    expect(timeline.change("a", { ...agentText("a tok-4f"), streaming: false }, now())).toBe(
      undefined,
    );
    timeline.commit(() => timeline.settle(now(), undefined));
    expect(texts(fixture).slice(2)).toEqual(["a tok-4f", "b tok-4f"]);
    expect(fixture.parsed().map((item) => (item.kind === "agent" ? item.text : ""))).toEqual([
      "a tok-4f",
      "b tok-4f",
    ]);
  });

  test("keeps the whole text, so that a piece that completes the value is found", () => {
    const fixture = setup();
    const { timeline, now } = fixture;
    timeline.add("a", agentText("tok"), now());
    timeline.flush();
    for (const piece of ["-4f", "9a2", "c7e"]) {
      timeline.append("a", piece, now());
      timeline.flush();
    }
    expect(texts(fixture)).toEqual(["", "", "", secretMark]);
  });

  test("leaves a tool output cut for its length without part of a value, however it ends", () => {
    const long = "q9".repeat(200);
    const fixture = setup([long]);
    const { timeline, now } = fixture;
    const output = `${"a".repeat(maxContentBytes + 10)}${long}${"b".repeat(maxContentBytes - 300)}`;
    timeline.add("t", toolOutput(null), now());
    timeline.append("t", `${output}${long.slice(0, 150)}`, now());
    timeline.flush();
    fixture.clock.time += largeItemIntervalMs;
    timeline.append("t", long.slice(150), now());
    timeline.flush();
    timeline.commit(() => timeline.settle(now(), undefined));
    expect(fixture.published).toHaveLength(3);
    expect(everythingHeld(fixture)).not.toContain("q9q9");
    const [item] = fixture.parsed();
    if (item?.kind !== "tool" || !("output" in item.tool)) throw new Error("expected output");
    expect(item.tool.outputTruncated).toBe(true);
    expect(item.tool.output?.endsWith(`b${secretMark}`)).toBe(true);
  });

  test("with nothing given, holds nothing back", () => {
    const fixture = setup([]);
    const { timeline, now } = fixture;
    timeline.add("a", agentText("tok-4f9a"), now());
    timeline.flush();
    timeline.append("a", "2c7e", now());
    timeline.flush();
    expect(texts(fixture)).toEqual(["tok-4f9a", "tok-4f9a2c7e"]);
  });
});

describe("an item that the mark makes longer", () => {
  const shortValue = "abcd";

  test("a notice near 4,000 characters is cut to 4,000", () => {
    const fixture = setup([shortValue]);
    fixture.timeline.commit(() =>
      fixture.timeline.addNow(
        "n",
        { kind: "notice", text: shortValue.repeat(1000) },
        fixture.now(),
      ),
    );
    const [item] = fixture.parsed();
    expect(item).toMatchObject({ kind: "notice" });
    expect(Array.from(item?.kind === "notice" ? item.text : "")).toHaveLength(4000);
    expect(timelineItemSchema.safeParse(item).success).toBe(true);
    expect(everythingHeld(fixture)).not.toContain(shortValue);
  });

  test("a message near the item limit goes on in another item, and every item fits and is valid", () => {
    const fixture = setup([shortValue]);
    const { timeline, now } = fixture;
    timeline.add("a", agentText(shortValue.repeat(Math.floor((maxItemBytes - 2000) / 4))), now());
    timeline.commit(() => timeline.settle(now(), undefined));
    const bodies = fixture.stored();
    expect(bodies.length).toBeGreaterThan(1);
    for (const body of bodies) {
      expect(Buffer.byteLength(body)).toBeLessThanOrEqual(maxItemBytes);
      expect(timelineItemSchema.safeParse(JSON.parse(body)).success).toBe(true);
      expect(body).not.toContain(shortValue);
    }
  });
});
