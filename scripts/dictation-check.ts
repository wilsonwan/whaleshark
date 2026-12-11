import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { Dictation } from "../apps/server/src/dictation/dictation.ts";
import { modelList } from "../apps/server/src/dictation/models.ts";
import {
  dictationDevices,
  type DictationDevice,
  type DictationState,
} from "../packages/protocol/src/index.ts";

/** `samples/jfk.wav` of `ggml-org/whisper.cpp`, pinned to a commit of 2026-12-11. */
export const sampleClip = {
  url: "https://raw.githubusercontent.com/ggml-org/whisper.cpp/c331e9ca30b539cb5104150cabd654b6d6cd011c/samples/jfk.wav",
  bytes: 352078,
  sha256: "59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e",
  text: "And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.",
};

export const requiredWords = 15;
const sampleRate = 16000;
const previewStepSamples = (sampleRate * 200) / 1000;
const liveTextModel = "parakeet-unified-en";

export interface CheckArgs {
  data: string | undefined;
  device: DictationDevice;
  model: string;
}

/** Reads the command line, or returns a message for people when it is wrong. */
export function parseCheckArgs(args: readonly string[]): CheckArgs | string {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        data: { type: "string" },
        device: { type: "string", default: "auto" },
        model: { type: "string", default: modelList.models[0]?.id ?? "" },
      },
      strict: true,
    }));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const device = values.device as DictationDevice;
  if (!dictationDevices.includes(device)) {
    return `--device is one of ${dictationDevices.join(", ")}`;
  }
  if (!modelList.models.some((entry) => entry.id === values.model)) {
    return `--model is one of ${modelList.models.map((entry) => entry.id).join(", ")}`;
  }
  return {
    data: values.data === undefined ? undefined : resolve(values.data),
    device,
    model: values.model,
  };
}

export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter((word) => word !== "");
}

/** How many of the expected words the heard text holds, each heard word counted once. */
export function matchedWords(expected: string, heard: string): number {
  const left = new Map<string, number>();
  for (const word of words(heard)) left.set(word, (left.get(word) ?? 0) + 1);
  let matched = 0;
  for (const word of words(expected)) {
    const count = left.get(word) ?? 0;
    if (count === 0) continue;
    left.set(word, count - 1);
    matched++;
  }
  return matched;
}

/** The samples of a 16 kHz mono 16-bit PCM WAV file. It throws on any other file. */
export function readWav(bytes: Uint8Array): Int16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") {
    throw new Error("The clip is not a WAV file");
  }
  let format: { pcm: boolean; channels: number; rate: number; bits: number } | undefined;
  for (let at = 12; at + 8 <= bytes.byteLength;) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (body + size > bytes.byteLength) throw new Error("The clip's WAV chunks run past its end");
    if (tag(at) === "fmt " && size >= 16) {
      format = {
        pcm: view.getUint16(body, true) === 1,
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (tag(at) === "data") {
      if (
        !format?.pcm ||
        format.channels !== 1 ||
        format.rate !== sampleRate ||
        format.bits !== 16
      ) {
        throw new Error("The clip is not 16 kHz mono 16-bit PCM");
      }
      const samples = new Int16Array(size / 2);
      for (let index = 0; index < samples.length; index++) {
        samples[index] = view.getInt16(body + index * 2, true);
      }
      return samples;
    }
    // RIFF pads each chunk to an even length.
    at = body + size + (size % 2);
  }
  throw new Error("The clip has no data chunk");
}

async function fetchClip(): Promise<Uint8Array> {
  const reply = await fetch(sampleClip.url);
  if (reply.status !== 200) throw new Error(`The sample clip's download answered ${reply.status}`);
  const bytes = new Uint8Array(await reply.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (bytes.byteLength !== sampleClip.bytes || sha256 !== sampleClip.sha256) {
    throw new Error(
      `The sample clip has ${bytes.byteLength} bytes and SHA-256 ${sha256}, not the pinned ones`,
    );
  }
  return bytes;
}

function waitForDownload(dictation: Dictation, id: string, out: (line: string) => void) {
  return new Promise<void>((resolveDownload, reject) => {
    let shownTenth = -1;
    const check = (state: DictationState) => {
      const download = state.models.find((model) => model.id === id)?.download;
      if (download?.state === "ready") {
        unsubscribe();
        resolveDownload();
      } else if (download?.state === "failed") {
        unsubscribe();
        reject(new Error(`The download failed: ${download.code}: ${download.message}`));
      } else if (download?.state === "downloading" && download.total > 0) {
        const tenth = Math.floor((download.received * 10) / download.total);
        if (tenth > shownTenth) {
          shownTenth = tenth;
          out(`Downloaded ${tenth * 10}% of ${download.total} bytes`);
        }
      }
    };
    const unsubscribe = dictation.subscribe(check);
    check(dictation.state());
  });
}

/**
 * Runs the check on the sample clip and returns the exit code.
 */
export async function runDictationCheck(
  args: readonly string[],
  out: (line: string) => void = (line) => console.log(line),
): Promise<number> {
  const parsed = parseCheckArgs(args);
  if (typeof parsed === "string") {
    out(parsed);
    return 2;
  }
  const dataDir = parsed.data ?? (await mkdtemp(join(tmpdir(), "whaleshark-dictation-")));
  out(`Data folder: ${dataDir}`);
  const dictation = new Dictation({
    dataDir,
    list: modelList,
    program: () => ({ backend: "real" }),
    log: (line) => out(`server: ${line}`),
  });
  try {
    dictation.configure({ model: parsed.model, device: parsed.device });
    const downloaded = waitForDownload(dictation, parsed.model, out);
    await dictation.download(parsed.model);
    await downloaded;
    const pcm = readWav(await fetchClip());
    out(`Sample clip: ${pcm.length} samples, ${pcm.length / sampleRate} seconds`);
    const loadStart = performance.now();
    const hold = await dictation.open();
    try {
      const loadMs = performance.now() - loadStart;
      out(`Device used: ${dictation.state().using}; load took ${Math.round(loadMs)} ms`);
      const probabilities = await hold.detectVoice(pcm);
      const speech = probabilities.filter((probability) => probability >= 0.5).length;
      out(`Voice detection: ${speech} of ${probabilities.length} frames are speech`);
      const transcribeStart = performance.now();
      const text = await hold.transcribe(pcm, { wordList: [] });
      out(`Transcription took ${Math.round(performance.now() - transcribeStart)} ms`);
      out(`Text: ${text}`);
      const secondStart = performance.now();
      const secondText = await hold.transcribe(pcm, { wordList: [] });
      out(`Second transcription took ${Math.round(performance.now() - secondStart)} ms`);
      out(`Second text: ${secondText}`);
      if (parsed.model === liveTextModel && hold.model.liveText) {
        await hold.startPreview();
        for (let at = 0; at < pcm.length; at += previewStepSamples) {
          const preview = await hold.feedPreview(pcm.slice(at, at + previewStepSamples));
          out(
            `Live text at ${Math.round(((at + previewStepSamples) * 1000) / sampleRate)} ms: ${preview.committed}|${preview.tentative}`,
          );
        }
        await hold.endPreview();
      }
      const matched = matchedWords(sampleClip.text, text);
      const total = words(sampleClip.text).length;
      out(`Matched ${matched} of ${total} words; ${requiredWords} are needed`);
      return matched >= requiredWords ? 0 : 1;
    } finally {
      hold.release();
    }
  } catch (error) {
    out(`The check failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    await dictation.close();
    if (parsed.data === undefined) await rm(dataDir, { recursive: true, force: true });
  }
}
