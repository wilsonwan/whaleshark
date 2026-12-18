export const sampleRateHz = 16_000;
const chunkSize = 3200;

export function pcm16(sample: number) {
  return Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
}

export function pcmChunks(inputRate: number, emit: (chunk: Int16Array) => void) {
  let chunk = new Int16Array(chunkSize);
  let length = 0;
  let previous = 0;
  let position = 0;

  function write(channels: Float32Array[]) {
    const frames = channels[0]?.length ?? 0;
    for (let i = 0; i < frames; i++) {
      let mono = 0;
      for (const channel of channels) mono += channel[i]!;
      mono /= channels.length;
      while (position <= 0) {
        chunk[length++] = pcm16(mono + ((mono - previous) * position) / sampleRateHz);
        if (length === chunkSize) {
          emit(chunk);
          chunk = new Int16Array(chunkSize);
          length = 0;
        }
        position += inputRate;
      }
      previous = mono;
      position -= sampleRateHz;
    }
  }

  return {
    write,
    flush() {
      if (length) emit(chunk.slice(0, length));
      length = 0;
    },
  };
}
