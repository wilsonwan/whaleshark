import { pcmChunks, sampleRateHz } from "./pcm";

declare const currentTime: number;
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class Recorder extends AudioWorkletProcessor {
  private start: number | undefined;
  private readonly pcm = pcmChunks(sampleRate, (pcm) => {
    const start = this.start!;
    this.start = start + pcm.length / sampleRateHz;
    this.port.postMessage({ pcm, start }, [pcm.buffer]);
  });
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
    if (inputs[0]?.[0]?.length) {
      this.start ??= currentTime;
      this.pcm.write(inputs[0]);
    }
    return true;
  }
}

registerProcessor("dictation", Recorder);
