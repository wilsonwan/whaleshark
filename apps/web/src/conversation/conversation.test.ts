import { describe, expect, test } from "vite-plus/test";
import type { SpokenUnit } from "../read-aloud";
import type { Answer } from "../requests/model";
import { approvalRequest, trustRequest } from "../test/requests";
import { chunks, hush, joined, voice } from "../test/sound";
import {
  clickNote,
  createConversation,
  longWorkMs,
  nothingToReadLine,
  onScreenLine,
  startedLine,
  type Said,
} from "./conversation";

async function settle() {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

function setup({
  running = false,
  heard = ["Run the tests"],
}: { running?: boolean; heard?: (string | Promise<string>)[] } = {}) {
  const log: string[] = [];
  let feed: ((pcm: Int16Array, capturedAtMs?: number) => void) | undefined;
  let opened = 0;
  let closed = 0;
  const texts = [...heard];
  const transcribed: number[] = [];
  const said: { text: string; item?: string; finish: (said: Said) => void }[] = [];
  const timers: { ms: number; run: () => void; cleared: boolean }[] = [];
  const answers: { request: string; answer: Answer }[] = [];
  const conversation = createConversation({
    running,
    settings: () => ({ pauseMs: 800, read: "full" }),
    ears: {
      open: async (chunk) => {
        opened++;
        feed = chunk;
        return () => {
          closed++;
          feed = undefined;
        };
      },
    },
    transcriber: {
      begin() {
        let samples = 0;
        return {
          audio: (pcm) => void (samples += pcm.length),
          finish: async () => {
            transcribed.push(samples);
            return texts.shift() ?? "";
          },
          cancel: () => log.push("cancelled"),
        };
      },
    },
    mouth: {
      say: (units: readonly SpokenUnit[], item?: string) =>
        new Promise<Said>((finish) => {
          said.push({ text: units.map((unit) => unit.text).join(" "), item, finish });
        }),
      stop: () => {
        log.push("stop");
        said.at(-1)?.finish("stopped");
      },
      pause: () => log.push("pause"),
      resume: () => log.push("resume"),
    },
    session: {
      send: async (text) => {
        log.push(`send ${text}`);
        return null;
      },
      answer: async (request, answer) => {
        answers.push({ request, answer });
        return null;
      },
    },
    timer: {
      after(ms, run) {
        const entry = { ms, run, cleared: false };
        timers.push(entry);
        return () => void (entry.cleared = true);
      },
    },
  });
  async function speak(sound: Int16Array) {
    for (const chunk of chunks(sound)) feed?.(chunk);
    await settle();
  }
  const saying = (ms = 1200) => joined(hush(600), voice(ms), hush(1200));
  return {
    conversation,
    log,
    said,
    timers,
    answers,
    transcribed,
    speak,
    chunk: (pcm: Int16Array, capturedAtMs: number) => feed?.(pcm, capturedAtMs),
    saying,
    ears: () => ({ opened, closed, open: !!feed }),
    phase: () => conversation.state().phase,
  };
}

describe("a voice conversation", () => {
  test("listens, sends what is said after a pause, and reads the answer", async () => {
    const t = setup();
    await settle();
    expect(t.phase()).toBe("listening");
    expect(t.ears().open).toBe(true);
    await t.speak(t.saying());
    expect(t.log).toEqual(["send Run the tests"]);
    expect(t.transcribed[0]).toBeGreaterThanOrEqual(1200 * 16);
    expect(t.phase()).toBe("working");
    t.conversation.turnEnded({
      answer: { text: "All **green**.\n\n```\nok\n```", item: "a1" },
      outcome: "done",
    });
    expect(t.phase()).toBe("speaking");
    expect(t.said[0]).toMatchObject({ text: "All green.", item: "a1" });
    t.said[0]!.finish("done");
    await settle();
    expect(t.phase()).toBe("listening");
  });

  test("a quiet room sends nothing", async () => {
    const t = setup();
    await settle();
    await t.speak(hush(6000));
    expect(t.log).toEqual([]);
    expect(t.phase()).toBe("listening");
  });

  test("long work is announced once, and a short turn is not", async () => {
    const t = setup();
    await settle();
    await t.speak(t.saying());
    expect(t.timers.map((timer) => timer.ms)).toEqual([longWorkMs]);
    t.timers[0]!.run();
    expect(t.said.map((entry) => entry.text)).toEqual([startedLine]);
    t.said[0]!.finish("done");
    await settle();
    expect(t.phase()).toBe("working");
    t.conversation.turnEnded({ answer: { text: "Done.", item: "a1" }, outcome: "done" });
    expect(t.said.map((entry) => entry.text)).toEqual([startedLine, "Done."]);

    const quick = setup();
    await settle();
    await quick.speak(quick.saying());
    quick.conversation.turnEnded({ answer: { text: "Done.", item: "a1" }, outcome: "done" });
    expect(quick.timers[0]!.cleared).toBe(true);
  });

  test("what is said during a turn goes to the turn", async () => {
    const t = setup({ running: true, heard: ["Also check the docs"] });
    await settle();
    expect(t.phase()).toBe("working");
    await t.speak(t.saying());
    expect(t.log).toEqual(["send Also check the docs"]);
    expect(t.phase()).toBe("working");
  });

  test("an answer that comes while the person talks waits, and is dropped once they said something", async () => {
    for (const heard of ["Also check the docs", ""]) {
      const t = setup({ running: true, heard: [heard] });
      await settle();
      await t.speak(joined(hush(600), voice(600)));
      t.conversation.turnEnded({ answer: { text: "All green.", item: "a1" }, outcome: "done" });
      expect(t.said).toEqual([]);
      expect(t.phase()).toBe("listening");
      await t.speak(joined(voice(600), hush(1200)));
      expect(t.log).toEqual(heard ? [`send ${heard}`] : []);
      expect(t.said.map((entry) => entry.text)).toEqual(heard ? [] : ["All green."]);
      expect(t.phase()).toBe(heard ? "working" : "speaking");
    }
  });

  test("an answer that waited for the person is read when they mute", async () => {
    const t = setup({ running: true });
    await settle();
    await t.speak(joined(hush(600), voice(600)));
    t.conversation.turnEnded({ answer: { text: "All green.", item: "a1" }, outcome: "done" });
    t.conversation.mute();
    expect(t.said.map((entry) => entry.text)).toEqual(["All green."]);
  });

  test("speaking over the answer stops it and is the next message", async () => {
    const t = setup({ heard: ["First", "Wait, use the other branch"] });
    await settle();
    await t.speak(t.saying());
    t.conversation.turnEnded({ answer: { text: "A long answer.", item: "a1" }, outcome: "done" });
    expect(t.phase()).toBe("speaking");
    await t.speak(t.saying(1500));
    expect(t.log).toEqual(["send First", "stop", "send Wait, use the other branch"]);
  });

  test("a short or faint sound while speaking does not stop the answer", async () => {
    const t = setup({ heard: ["First"] });
    await settle();
    await t.speak(t.saying());
    t.conversation.turnEnded({ answer: { text: "An answer.", item: "a1" }, outcome: "done" });
    await t.speak(joined(hush(300), voice(250), hush(1000)));
    await t.speak(joined(hush(300), voice(1500, 900), hush(1000)));
    expect(t.log).toEqual(["send First"]);
    expect(t.phase()).toBe("speaking");
  });

  test("a request is read, and a clear yes answers only that request", async () => {
    const t = setup({ running: true, heard: ["maybe", "yes"] });
    await settle();
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "git status" } }),
    );
    expect(t.said[0]!.text).toBe("It asks to run git status. Allow it? Say yes or no.");
    t.said[0]!.finish("done");
    await settle();
    expect(t.phase()).toBe("listening");
    await t.speak(t.saying());
    expect(t.said[1]!.text).toBe("Say yes or no.");
    t.said[1]!.finish("done");
    await settle();
    await t.speak(t.saying());
    expect(t.answers).toEqual([{ request: "r1", answer: { kind: "approval", choice: "once" } }]);
    expect(t.log).toEqual([]);
  });

  test("after two unclear answers the request is left to the screen, with the microphone closed", async () => {
    const t = setup({ running: true, heard: ["hmm", "what", "yes"] });
    await settle();
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "ls" } }),
    );
    t.said[0]!.finish("done");
    await settle();
    await t.speak(t.saying());
    t.said[1]!.finish("done");
    await settle();
    await t.speak(t.saying());
    expect(t.said[2]!.text).toBe(onScreenLine);
    expect(t.ears().open).toBe(false);
    expect(t.conversation.state().note).toBe(clickNote);
    t.said[2]!.finish("done");
    await settle();
    expect(t.phase()).toBe("working");
    t.conversation.requestClosed("r1");
    await settle();
    expect(t.ears().open).toBe(true);
    expect(t.conversation.state().note).toBeNull();
    await t.speak(t.saying());
    expect(t.answers).toEqual([]);
    expect(t.log).toEqual(["send yes"]);
  });

  test("a risky request needs a click, and the microphone is closed until it is answered", async () => {
    const t = setup({ running: true });
    await settle();
    t.conversation.requestOpened(approvalRequest("r1"));
    expect(t.said[0]!.text).toBe("It asks to run a command. Answer on screen.");
    expect(t.ears().open).toBe(false);
    expect(t.conversation.state().note).toBe(clickNote);
    t.said[0]!.finish("done");
    await settle();
    expect(t.phase()).toBe("working");
    t.conversation.requestClosed("r1");
    await settle();
    expect(t.ears().open).toBe(true);

    const trust = setup({ running: true });
    await settle();
    trust.conversation.requestOpened(trustRequest("t1"));
    expect(trust.said[0]!.text).toBe("It asks to trust this folder. Answer on screen.");
    expect(trust.ears().open).toBe(false);
  });

  test("a yes for a request that closed is not taken as an answer", async () => {
    const t = setup({ running: true, heard: ["yes"] });
    await settle();
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "ls" } }),
    );
    t.said[0]!.finish("done");
    await settle();
    t.conversation.requestClosed("r1");
    expect(t.phase()).toBe("working");
    await t.speak(t.saying());
    expect(t.answers).toEqual([]);
  });

  test("a request answered on screen is not read further, and what was being said for it goes nowhere", async () => {
    for (const command of ["ls", "rm -r out"]) {
      const t = setup({ running: true, heard: ["yes"] });
      await settle();
      t.conversation.requestOpened(
        approvalRequest("r1", { subject: { kind: "command", command } }),
      );
      t.conversation.requestClosed("r1");
      await settle();
      expect(t.log).toEqual(["stop"]);
      expect(t.phase()).toBe("working");
      expect(t.ears().open).toBe(true);
    }
    const t = setup({ running: true, heard: ["yes"] });
    await settle();
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "ls" } }),
    );
    t.said[0]!.finish("done");
    await settle();
    await t.speak(joined(hush(600), voice(600)));
    t.conversation.requestClosed("r1");
    await t.speak(hush(1200));
    expect(t.log).toEqual(["cancelled"]);
    expect(t.phase()).toBe("working");
  });

  test("mute closes the microphone and drops what was being said", async () => {
    const t = setup();
    await settle();
    await t.speak(joined(hush(600), voice(800)));
    t.conversation.mute();
    expect(t.ears()).toMatchObject({ open: false, closed: 1 });
    expect(t.log).toEqual(["cancelled"]);
    t.conversation.unmute();
    await settle();
    expect(t.ears()).toMatchObject({ open: true, opened: 2 });
  });

  test.each(["mute", "pause"] as const)(
    "%s cancels writing without holding the next answer",
    async (action) => {
      let finish!: (text: string) => void;
      const pending = new Promise<string>((resolve) => (finish = resolve));
      const t = setup({ running: true, heard: [pending, "Next"] });
      await settle();
      await t.speak(t.saying());
      expect(t.phase()).toBe("writing");
      t.conversation[action]();
      if (action === "mute") t.conversation.unmute();
      else t.conversation.resume();
      await settle();
      expect(t.log).toContain("cancelled");
      expect(t.phase()).toBe("working");
      await t.speak(t.saying());
      expect(t.log).toContain("send Next");
      finish("Cancelled");
      await settle();
      expect(t.log).not.toContain("send Cancelled");
      expect(t.phase()).toBe("working");
      t.conversation.turnEnded({ answer: { text: "Done.", item: "a1" }, outcome: "done" });
      expect(t.said).toMatchObject([{ text: "Done.", item: "a1" }]);
    },
  );

  test("pause holds the answer until it resumes", async () => {
    const t = setup();
    await settle();
    await t.speak(t.saying());
    t.conversation.pause();
    expect(t.ears().open).toBe(false);
    t.conversation.turnEnded({ answer: { text: "Held.", item: "a1" }, outcome: "done" });
    expect(t.said).toEqual([]);
    t.conversation.resume();
    await settle();
    expect(t.said[0]!.text).toBe("Held.");
    expect(t.ears().open).toBe(true);
    expect(t.log).toEqual(["send Run the tests", "pause", "resume"]);
  });

  test("while paused, a request is not read aloud until it resumes", async () => {
    const t = setup({ running: true });
    await settle();
    t.conversation.pause();
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "git status" } }),
    );
    expect(t.said).toEqual([]);
    t.conversation.resume();
    await settle();
    expect(t.said[0]!.text).toBe("It asks to run git status. Allow it? Say yes or no.");
  });

  test("resume reads the current request before accepting a reply, ahead of a held answer", async () => {
    const t = setup({ running: true, heard: ["yes"] });
    await settle();
    t.conversation.pause();
    t.conversation.turnEnded({ answer: { text: "Held.", item: "a1" }, outcome: "done" });
    t.conversation.turnStarted();
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "git status" } }),
    );
    expect(t.said).toEqual([]);
    t.conversation.resume();
    await settle();
    expect(t.said[0]!.text).toBe("It asks to run git status. Allow it? Say yes or no.");
    await t.speak(t.saying());
    expect(t.answers).toEqual([]);
    t.said[0]!.finish("done");
    await settle();
    await t.speak(t.saying());
    expect(t.answers).toEqual([{ request: "r1", answer: { kind: "approval", choice: "once" } }]);
  });

  test("a short reply immediately after a resumed question is heard", async () => {
    const t = setup({ running: true, heard: ["yes"] });
    await settle();
    t.conversation.pause();
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "ls" } }),
    );
    t.conversation.resume();
    await settle();
    await t.speak(joined(hush(600), voice(600), hush(200)));
    t.said[0]!.finish("done");
    await settle();
    await t.speak(joined(voice(200), hush(1200)));
    expect(t.answers).toEqual([{ request: "r1", answer: { kind: "approval", choice: "once" } }]);
  });

  test("resuming the last part of a question keeps the microphone calibrated", async () => {
    const t = setup({ running: true, heard: ["yes"] });
    await settle();
    await t.speak(hush(600));
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "ls" } }),
    );
    t.conversation.pause();
    t.conversation.resume();
    await settle();
    await t.speak(hush(200));
    t.said[0]!.finish("done");
    await settle();
    await t.speak(joined(voice(200), hush(1200)));
    expect(t.answers).toEqual([{ request: "r1", answer: { kind: "approval", choice: "once" } }]);
  });

  test("a chunk spanning the end of a question counts only the reply after it", async () => {
    const t = setup({ running: true, heard: ["yes"] });
    await settle();
    await t.speak(hush(600));
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "ls" } }),
    );
    const before = performance.now();
    t.said[0]!.finish("done");
    await settle();
    t.chunk(joined(voice(180), hush(20)), before - 180);
    await t.speak(hush(1200));
    expect(t.transcribed).toEqual([]);
    expect(t.answers).toEqual([]);
    await t.speak(joined(voice(200), hush(1200)));
    expect(t.answers).toEqual([{ request: "r1", answer: { kind: "approval", choice: "once" } }]);
  });

  test("a request that could not be read needs an answer on screen", async () => {
    const t = setup({ running: true, heard: ["yes"] });
    await settle();
    t.conversation.requestOpened(
      approvalRequest("r1", { subject: { kind: "command", command: "ls" } }),
    );
    t.said[0]!.finish({ failure: "Voice unavailable." });
    await settle();
    await t.speak(t.saying());
    expect(t.answers).toEqual([]);
    expect(t.ears().open).toBe(false);
    expect(t.conversation.state().note).toBe(clickNote);
    t.conversation.requestClosed("r1");
    expect(t.conversation.state().note).toBeNull();
  });

  test("end stops everything", async () => {
    const t = setup();
    await settle();
    await t.speak(t.saying());
    t.conversation.turnEnded({ answer: { text: "Answer.", item: "a1" }, outcome: "done" });
    t.conversation.end();
    expect(t.conversation.state()).toMatchObject({ ended: true });
    expect(t.ears().open).toBe(false);
    expect(t.log).toContain("stop");
  });

  test("ending mid-sentence cancels what was heard and sends nothing", async () => {
    const t = setup();
    await settle();
    await t.speak(joined(hush(600), voice(800)));
    t.conversation.end("The screen locked or the computer went to sleep.");
    await settle();
    expect(t.log).toContain("cancelled");
    expect(t.log.some((line) => line.startsWith("send"))).toBe(false);
    expect(t.ears().open).toBe(false);
  });

  test("ending while the microphone is still opening closes it as soon as it opens", async () => {
    let opened!: (release: () => void) => void;
    const release = { closed: false };
    const conversation = createConversation({
      running: false,
      settings: () => ({ pauseMs: 800, read: "full" }),
      ears: { open: () => new Promise((resolve) => (opened = resolve)) },
      transcriber: { begin: () => ({ audio() {}, finish: async () => "", cancel() {} }) },
      mouth: { say: async () => "done", stop() {}, pause() {}, resume() {} },
      session: { send: async () => null, answer: async () => null },
      timer: { after: () => () => {} },
    });
    conversation.end();
    opened(() => (release.closed = true));
    await settle();
    expect(release.closed).toBe(true);
  });

  test("a turn that stops or fails says so", async () => {
    const t = setup();
    await settle();
    await t.speak(t.saying());
    t.conversation.turnEnded({ answer: null, outcome: "failed" });
    expect(t.said[0]!.text).toBe("The turn failed. The reason is on screen.");
  });

  test("a turn that fails after writing something reads it and says it failed", async () => {
    const t = setup();
    await settle();
    await t.speak(t.saying());
    t.conversation.turnEnded({ answer: { text: "Let me run it.", item: "a1" }, outcome: "failed" });
    expect(t.said[0]!.text).toBe("Let me run it. The turn failed. The reason is on screen.");
  });

  test("a microphone that cannot open ends the conversation with the reason", async () => {
    const conversation = createConversation({
      running: false,
      settings: () => ({ pauseMs: 800, read: "full" }),
      ears: { open: () => Promise.reject(new Error("No microphone found.")) },
      transcriber: { begin: () => ({ audio() {}, finish: async () => "", cancel() {} }) },
      mouth: { say: async () => "done", stop() {}, pause() {}, resume() {} },
      session: { send: async () => null, answer: async () => null },
      timer: { after: () => () => {} },
    });
    await settle();
    expect(conversation.state()).toMatchObject({ ended: true, note: "No microphone found." });
  });

  test("an answer of only code is said to be on screen, and then it listens again", async () => {
    const t = setup();
    await settle();
    await t.speak(t.saying());
    t.conversation.turnEnded({ answer: { text: "```\nok\n```", item: "a1" }, outcome: "done" });
    expect(t.said).toMatchObject([{ text: nothingToReadLine, item: "a1" }]);
    t.said[0]!.finish("done");
    await settle();
    expect(t.phase()).toBe("listening");
  });
});
