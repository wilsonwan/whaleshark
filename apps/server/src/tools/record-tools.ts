import {
  BrowserReadError,
  errorCode,
  maxProofSentenceLength,
  proofSentenceSchema,
} from "@whaleshark/protocol";
import { z } from "zod";
import {
  RecordingRefused,
  type Recording,
  type RecordingEnd,
  type Recordings,
} from "../recordings/recordings.ts";
import { defineTool, type ToolCall, type ToolEntry, type ToolOutcome } from "./catalogue.ts";
import { deviceInput, failure, problemOf } from "./device-tools.ts";
import { ActionRefused, personPermission } from "./person-permission.ts";

const ends: Record<RecordingEnd, string> = {
  time: "It ended by itself after 3 minutes, the most that one may take.",
  size: "It ended by itself because its file reached the most that one may have.",
  device: "It ended by itself because the device showed its screen no more.",
  turn: "It ended with your turn.",
  person: "The person stopped it. Do not film the browser again unless they ask for it.",
  share: "It ended by itself because the person shares the browser with you no more.",
  "agent-page": "The recording ended because you no longer have access to the page you opened.",
  app: "It ended by itself because the desktop app that shares the browser disconnected.",
  browser: "It ended by itself because the browser showed its page no more.",
};

const seconds = (ms: number) => Math.round(ms / 100) / 10;

const shown = ({ id, duration, size, sentences, end }: Recording) => ({
  recording: id,
  seconds: seconds(duration),
  sentences: sentences.length,
  megabytes: Math.round(size / 1e5) / 10,
  ...(end && { note: ends[end] }),
});

function recordTool<Input>(
  entry: Pick<ToolEntry<Input>, "name" | "title" | "description" | "input"> & {
    run(recordings: Recordings, call: ToolCall<Input>): Promise<object>;
  },
): ToolEntry {
  return defineTool<Input>({
    ...entry,
    area: "proof",
    core: false,
    askFirst: false,
    needsTurn: true,
    async run(call): Promise<ToolOutcome> {
      const { recordings } = call;
      if (!recordings) return failure(errorCode.unsupported, "This server makes no recordings.");
      try {
        return { text: JSON.stringify(await entry.run(recordings, call)) };
      } catch (error) {
        if (error instanceof RecordingRefused) return failure(errorCode.failed, error.message);
        if (error instanceof BrowserReadError) return { error: error.message, code: error.code };
        return problemOf(error, call, entry.name);
      }
    },
  });
}

async function startBrowser(recordings: Recordings, call: ToolCall<unknown>) {
  const { browser, session, signal } = call;
  if (!browser) throw new BrowserReadError();
  const permission = personPermission(call, {
    tool: "record_start",
    title: browser.isAgentPage(session)
      ? "Let the agent film the page it opened in Browser?"
      : "Let the agent film the browser that you share?",
    shown: { films: "The page in the browser, for at most 3 minutes" },
  });
  if (!permission) throw new ActionRefused();
  const before = await recordings.startBrowser(
    session,
    (target) =>
      browser.film(session, target, permission.signal, permission.approve, permission.check),
    signal,
  );
  return { browser: true, recording: "runs", ...(before && { earlier: shown(before) }) };
}

const start = recordTool({
  name: "record_start",
  title: "Record a device or the browser",
  description:
    "Start a video for show_proof. Record a device's screen or set browser to true to film the page you opened with browser_open or the person shared for use. Use video for movement or several steps and a picture for a still result. First bring the app to the start of the change and plan each step. Say one sentence with record_say before each step, then do it with the device tools or browser_act. Everything on screen is in the video, so show nothing private. Film only what proves the change. Aim for under a minute and finish with record_stop. The video ends automatically after 3 minutes or when your turn ends. Returns once the video runs. Name a real phone only when the person wants it to be used.",
  input: z
    .strictObject({
      device: deviceInput,
      browser: z
        .literal(true)
        .optional()
        .describe(
          "Films the page you opened with browser_open or the person shared for use, and no device.",
        ),
    })
    .refine(({ device, browser }) => !device || !browser, { path: ["browser"] }),
  async run(recordings, call) {
    const { session, input, signal } = call;
    if (input.browser) return startBrowser(recordings, call);
    const { device, before } = await recordings.start(session, input.device, signal);
    return {
      device: device.id,
      recording: "runs",
      ...(before && { earlier: shown(before) }),
    };
  },
});

export const deviceRecording: ToolEntry = {
  ...start,
  title: "Record a device",
  description:
    "Record a device screen for show_proof. Show only the change, using made-up data. Use record_say before each step, aim for under a minute and finish with record_stop. Recording ends after three minutes or when the turn ends. Name a real phone only when the person asks.",
  input: z.strictObject({ device: deviceInput }),
};

const say = recordTool({
  name: "record_say",
  title: "Say a sentence in a recording",
  description:
    "Say one sentence in the video that you record. The person hears or reads it while they watch. Call it BEFORE each action, and tell what is on the screen and what you do next, such as: This is the list of devices. I press Connect a phone. Use plain words, without paths or code. It waits until the sentence before is over, and returns a moment after this one began, so act right away. at is when it began, and takes is about how long it takes to say, both in seconds. Wait that long before the next action only when the person has to look at something first.",
  input: z.strictObject({ text: proofSentenceSchema }),
  async run(recordings, { session, input, signal, conversation, scrubGrant }) {
    const granted = scrubGrant?.(input.text) ?? input.text;
    const text = conversation?.scrub(session, granted) ?? granted;
    const cut = Array.from(text).slice(0, maxProofSentenceLength).join("");
    const { at, takes } = await recordings.say(session, cut, signal);
    return { at: seconds(at), takes: seconds(takes) };
  },
});

const stop = recordTool({
  name: "record_stop",
  title: "End a recording",
  description:
    "End the video that you record, once the result of the last step is on the screen. It waits until the last sentence is over. Returns the id of the recording, how long it is, and why it ended earlier if it did. Then give the id as recording to show_proof. When something went wrong in it, record it again: a recording that no proof shows is removed after a day, and only your last 5 are kept.",
  input: z.strictObject({}),
  run: async (recordings, { session, signal }) => shown(await recordings.stop(session, signal)),
});

export const recordTools: ToolEntry[] = [start, say, stop];
