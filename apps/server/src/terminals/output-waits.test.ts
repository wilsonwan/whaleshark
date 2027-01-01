import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { MethodError } from "../method-error.ts";
import { TestClock } from "../test-sessions.ts";
import { ControlStripper, keptOutputBytes, OutputWaits, type WaitOutcome } from "./output-waits.ts";

const bytes = (text: string) => Buffer.from(text, "utf8");

function setup() {
  const clock = new TestClock();
  const waits = new OutputWaits(clock);
  waits.track("t1", 0);
  waits.track("t2", 0);
  return { clock, waits };
}

function watch(promise: Promise<WaitOutcome>): () => WaitOutcome | Error | undefined {
  let outcome: WaitOutcome | Error | undefined;
  promise.then(
    (value) => (outcome = value),
    (error: unknown) => {
      if (!(error instanceof Error)) throw error;
      outcome = error;
    },
  );
  return () => outcome;
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("waits on a terminal's output", () => {
  test("output after an offset ends the wait, at once when it already came", async () => {
    const { waits } = setup();
    waits.output("t1", bytes("hello"));
    expect(await waits.wait("t1", { kind: "output", after: 2 }, 1000, "running")).toEqual({
      kind: "output",
      offset: 5,
    });
    const later = watch(waits.wait("t1", { kind: "output", after: 5 }, 1000, "running"));
    waits.output("t2", bytes("elsewhere"));
    await settled();
    expect(later()).toBeUndefined();
    waits.output("t1", bytes("!"));
    await settled();
    expect(later()).toEqual({ kind: "output", offset: 6 });
  });

  test("quiet ends once no output came for its time, counted again at each output", async () => {
    const { clock, waits } = setup();
    const quiet = watch(waits.wait("t1", { kind: "quiet", quietMs: 500 }, 10_000, "running"));
    clock.advance(400);
    waits.output("t1", bytes("busy"));
    clock.advance(400);
    await settled();
    expect(quiet()).toBeUndefined();
    clock.advance(100);
    await settled();
    expect(quiet()).toEqual({ kind: "quiet", offset: 4 });
  });

  test("text is found across chunks and control sequences, only after its offset", async () => {
    const { waits } = setup();
    waits.output("t1", bytes("ready\n"));
    const before = await waits.wait(
      "t1",
      { kind: "text", text: "ready", after: 0 },
      1000,
      "running",
    );
    expect(before).toEqual({ kind: "text", offset: 6 });

    const ready = watch(
      waits.wait("t1", { kind: "text", text: "ready", after: 6 }, 1000, "running"),
    );
    waits.output("t1", bytes("not yet\n"));
    waits.output("t1", bytes("re\u001b[31m"));
    await settled();
    expect(ready()).toBeUndefined();
    waits.output("t1", bytes("a\u001b]0;title\u0007dy"));
    await settled();
    expect(ready()).toEqual({ kind: "text", offset: 6 + 8 + 7 + 13 });
  });

  test("text split inside a character and inside an escape sequence is still found", async () => {
    const { waits } = setup();
    const found = watch(
      waits.wait("t1", { kind: "text", text: "größe", after: 0 }, 1000, "running"),
    );
    const whole = bytes("grö\u001b[1mße");
    waits.output("t1", whole.subarray(0, 3));
    waits.output("t1", whole.subarray(3, 6));
    await settled();
    expect(found()).toBeUndefined();
    waits.output("t1", whole.subarray(6));
    await settled();
    expect(found()).toEqual({ kind: "text", offset: whole.length });
  });

  test("a wait ends with timed_out at its time limit, with the offset then", async () => {
    const { clock, waits } = setup();
    const waiting = watch(
      waits.wait("t1", { kind: "text", text: "never", after: 0 }, 2000, "running"),
    );
    waits.output("t1", bytes("something else"));
    clock.advance(1999);
    await settled();
    expect(waiting()).toBeUndefined();
    clock.advance(1);
    await settled();
    expect(waiting()).toEqual({ kind: "timed_out", offset: 14 });
  });

  test("exit ends with the shell's exit or the host's loss, and closing ends every wait", async () => {
    const { waits } = setup();
    const exit = watch(waits.wait("t1", { kind: "exit" }, 1000, "running"));
    const output = watch(waits.wait("t1", { kind: "output", after: 0 }, 1000, "running"));
    waits.ended("t1", "exited");
    await settled();
    expect(exit()).toEqual({ kind: "exited", offset: 0 });
    expect(output()).toBeUndefined();
    waits.ended("t1", "closed");
    await settled();
    expect(output()).toEqual({ kind: "closed", offset: 0 });
    expect(await waits.wait("t2", { kind: "exit" }, 1000, "lost")).toEqual({
      kind: "lost",
      offset: 0,
    });
  });

  test("the server holds 16 waits at once, and a 17th is refused until one ends", async () => {
    const { clock, waits } = setup();
    for (let i = 0; i < 16; i++) {
      void waits.wait("t1", { kind: "quiet", quietMs: 1000 + i }, 60_000, "running");
    }
    const refused = await waits
      .wait("t2", { kind: "exit" }, 1000, "running")
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(MethodError);
    expect(refused).toMatchObject({
      code: errorCode.terminalBusy,
      message: "The server already runs 16 waits, its most.",
    });
    clock.advance(1000);
    await settled();
    expect(await waits.wait("t2", { kind: "exit" }, 1000, "exited")).toMatchObject({
      kind: "exited",
    });
  });

  test("cancelling a wait clears both timers, including when already cancelled", async () => {
    const { waits, clock } = setup();
    const controller = new AbortController();
    const wait = () =>
      waits.wait("t1", { kind: "quiet", quietMs: 500 }, 1000, "running", controller.signal);
    const first = wait();
    expect(clock.pending).toBe(2);
    controller.abort();
    expect(clock.pending).toBe(0);
    await expect(first).rejects.toBe(controller.signal.reason);
    await expect(wait()).rejects.toBe(controller.signal.reason);
    expect(clock.pending).toBe(0);
  });

  test("text of 1 to 200 characters is waited for, and other lengths are refused", async () => {
    const { waits } = setup();
    for (const text of ["", "x".repeat(201)]) {
      await expect(
        waits.wait("t1", { kind: "text", text, after: 0 }, 1000, "running"),
      ).rejects.toMatchObject({ code: errorCode.invalidParams });
    }
    waits.output("t1", bytes("x".repeat(200)));
    expect(
      await waits.wait("t1", { kind: "text", text: "x".repeat(200), after: 0 }, 1000, "running"),
    ).toMatchObject({ kind: "text" });
  });

  test("an offset inside an escape skips its remaining bytes, even across chunks", async () => {
    const { waits, clock } = setup();
    waits.output("t1", bytes("before\u001b["));
    const hidden = waits.wait("t1", { kind: "text", after: 8, text: "31mred" }, 100, "running");
    waits.output("t1", bytes("31mred"));
    const replay = waits.wait("t1", { kind: "text", after: 8, text: "31mred" }, 100, "running");
    const visible = waits.wait("t1", { kind: "text", after: 8, text: "red" }, 100, "running");
    clock.advance(100);
    expect((await Promise.all([hidden, replay, visible])).map((r) => r.kind)).toEqual([
      "timed_out",
      "timed_out",
      "text",
    ]);
  });

  test("lookback starts exactly 64 KiB back within a chunk, keeping the escape state", async () => {
    const { waits, clock } = setup();
    waits.output("t1", bytes("\u001b]0;"));
    waits.output("t1", bytes("old-title\u0007markerfirst"));
    waits.output("t1", bytes("x".repeat(32768)));
    waits.output("t1", bytes("y".repeat(32768 - 5)));
    const search = (text: string) =>
      waits.wait("t1", { kind: "text", after: 0, text }, 100, "running");
    const results = ["marker", "rfirst", "first"].map(search);
    clock.advance(100);
    expect((await Promise.all(results)).map((r) => r.kind)).toEqual([
      "timed_out",
      "timed_out",
      "text",
    ]);
  });

  test("a control string starting before retained output remains hidden", async () => {
    const { waits, clock } = setup();
    waits.output("t1", bytes("\u001b]0;"));
    waits.output("t1", bytes("hidden\u0007visible".padEnd(65536, "x")));
    const results = ["hidden", "visible"].map((text) =>
      waits.wait("t1", { kind: "text", after: 0, text }, 100, "running"),
    );
    clock.advance(100);
    expect((await Promise.all(results)).map((r) => r.kind)).toEqual(["timed_out", "text"]);
  });

  test("only the last 64 KiB of a terminal's output is kept for looking back", async () => {
    const { waits } = setup();
    waits.output("t1", bytes("marker"));
    for (let i = 0; i < 4; i++) waits.output("t1", new Uint8Array(keptOutputBytes / 2));
    const waiting = watch(
      waits.wait("t1", { kind: "text", text: "marker", after: 0 }, 1000, "running"),
    );
    await settled();
    expect(waiting()).toBeUndefined();
  });
});

describe("removing control sequences", () => {
  test("a split screen clear and title end just before the first printable byte", () => {
    const stripper = new ControlStripper();
    expect(stripper.push(bytes("\x1b[2"))).toBe("");
    expect(stripper.push(bytes("J\x1b[H\x1b]0;title\x07🐋"))).toBe("🐋");
  });

  test("keeps text, line feeds and tabs, and drops escapes, strings and other controls", () => {
    const stripper = new ControlStripper();
    const input =
      "a\tb\r\n\u001b[1;31mred\u001b[0m\u001b]0;title\u001b\\c\u001bPdcs\u0007d\u0008\u009be\u001b(Bf";
    expect(stripper.push(bytes(input))).toBe("a\tb\nredcdef");
  });
});
