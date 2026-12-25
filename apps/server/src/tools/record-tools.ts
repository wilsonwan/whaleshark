import { errorCode, maxProofSentenceLength, proofSentenceSchema } from "@whaleshark/protocol";
import { z } from "zod";
import {
  RecordingRefused,
  type Recording,
  type RecordingEnd,
  type Recordings,
} from "../recordings/recordings.ts";
import { defineTool, type ToolCall, type ToolEntry, type ToolOutcome } from "./catalogue.ts";
import { deviceInput, failure, problemOf } from "./device-tools.ts";

const ends: Record<RecordingEnd, string> = {
  time: "It ended by itself after 3 minutes, the most that one may take.",
  size: "It ended by itself because its file reached the most that one may have.",
  device: "It ended by itself because the device showed its screen no more.",
  turn: "It ended with your turn.",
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
      if (!recordings) return failure(errorCode.unsupported, "This server records no devices.");
      try {
        return { text: JSON.stringify(await entry.run(recordings, call)) };
      } catch (error) {
        if (error instanceof RecordingRefused) return failure(errorCode.failed, error.message);
        return problemOf(error, call, entry.name);
      }
    },
  });
}

const start = recordTool({
  name: "record_start",
  title: "Record a device",
  description:
    "Begin a video of a device's screen, to show the person what you built with show_proof. Record what moves or takes several steps; for anything else a picture is better. First bring the app to the place where the change begins, and know each step that you will take. Then, for each step: say one sentence with record_say, and do it with the device tools. Everything on the screen is in the video, so show nothing private. Keep it under a minute and only on what changed; it ends by itself after 3 minutes, and with your turn. End it with record_stop. Returns once the video runs. Name a real phone only when the person wants it to be used.",
  input: z.strictObject({ device: deviceInput }),
  async run(recordings, { session, input, signal }) {
    const { device, before } = await recordings.start(session, input.device, signal);
    return {
      device: device.id,
      recording: "runs",
      ...(before && { earlier: shown(before) }),
    };
  },
});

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
