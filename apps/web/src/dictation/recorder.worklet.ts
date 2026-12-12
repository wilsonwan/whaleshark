import { pcmChunks } from "./pcm";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class Recorder extends AudioWorkletProcessor {
  private readonly pcm = pcmChunks(sampleRate, (chunk) =>
    this.port.postMessage(chunk, [chunk.buffer]),
  );
  private stopped = false;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.stopped = true;
      this.pcm.flush();
      this.port.postMessage(null);
    };
  }

  process(inputs: Float32Array[][]) {
    if (this.stopped) return false;
    this.pcm.write(inputs[0]!);
    return true;
  }
}

registerProcessor("dictation", Recorder);
