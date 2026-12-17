import { readFileSync } from "node:fs";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { lexiconOf, phonemize, type Lexicon } from "./phonemes.ts";
import type { VoiceBackend, VoicePaths } from "./voice-backend.ts";

/** The model takes at most 512 tokens, the two pads included. */
const maxTokens = 510;
/** A voice file holds one style of 256 floats for each length of input up to 510 tokens. */
const styleSize = 256;

/** The phoneme symbols of the tokenizer file, by the id the model knows each by. */
export function vocabularyOf(tokenizer: unknown): ReadonlyMap<string, number> {
  const vocab = (tokenizer as { model?: { vocab?: unknown } }).model?.vocab;
  if (typeof vocab !== "object" || vocab === null)
    throw new Error("The tokenizer has no vocabulary");
  return new Map(
    Object.entries(vocab).filter((entry): entry is [string, number] => Number.isInteger(entry[1])),
  );
}

/** The ids of phonemes, cut at spaces into runs the model takes. */
export function tokenRuns(phonemes: string, vocabulary: ReadonlyMap<string, number>): number[][] {
  const runs: number[][] = [];
  let run: number[] = [];
  let lastSpace = -1;
  for (const symbol of phonemes) {
    const id = vocabulary.get(symbol);
    if (id === undefined) continue;
    if (symbol === " ") lastSpace = run.length;
    run.push(id);
    if (run.length === maxTokens) {
      const cut = lastSpace > 0 ? lastSpace : run.length;
      runs.push(run.slice(0, cut));
      run = run.slice(cut + (lastSpace > 0 ? 1 : 0));
      lastSpace = -1;
    }
  }
  if (run.length) runs.push(run);
  return runs;
}

function toPcm(parts: readonly Float32Array[]): Int16Array {
  const pcm = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    for (const sample of part)
      pcm[at++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
  }
  return pcm;
}

export async function loadKokoro(paths: VoicePaths, threads: number): Promise<VoiceBackend> {
  const read = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
  const vocabulary = vocabularyOf(read(paths.tokenizer));
  const lexicon: Lexicon = lexiconOf(paths.lexicons.map(read));
  const session = await InferenceSession.create(paths.model, {
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    executionProviders: ["cpu"],
  });
  const styles = new Map<string, Float32Array>();
  function style(voice: string, length: number): Float32Array {
    let table = styles.get(voice);
    if (!table) {
      const path = paths.voices[voice];
      if (!path) throw new Error("Unknown voice");
      const bytes = readFileSync(path);
      table = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
      styles.set(voice, table);
    }
    const rows = table.length / styleSize;
    const row = Math.min(length, rows - 1);
    return table.slice(row * styleSize, (row + 1) * styleSize);
  }
  return {
    async speak(text, voice, speed) {
      const parts: Float32Array[] = [];
      for (const run of tokenRuns(phonemize(text, lexicon), vocabulary)) {
        const ids = BigInt64Array.from([0, ...run, 0], (id) => BigInt(id));
        const output = await session.run({
          input_ids: new Tensor("int64", ids, [1, ids.length]),
          style: new Tensor("float32", style(voice, run.length), [1, styleSize]),
          speed: new Tensor("float32", Float32Array.of(speed), [1]),
        });
        const waveform = output[session.outputNames[0]!]?.data;
        if (waveform instanceof Float32Array) parts.push(waveform);
      }
      return toPcm(parts);
    },
    close: () => session.release(),
  };
}
