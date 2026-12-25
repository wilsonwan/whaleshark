import { afterEach, expect, test, vi } from "vite-plus/test";

afterEach(() => vi.unstubAllGlobals());

test("stopping the worklet flushes its last partial chunk before acknowledging", async () => {
  const postMessage = vi.fn((data, transfer = []) => structuredClone(data, { transfer }));
  const port = { postMessage, onmessage: () => {} };
  let Processor!: new () => { process(inputs: Float32Array[][]): boolean };
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      port = port;
    },
  );
  vi.stubGlobal("sampleRate", 16000);
  vi.stubGlobal("currentTime", 2);
  vi.stubGlobal("registerProcessor", (_name: string, processor: typeof Processor) => {
    Processor = processor;
  });
  await import("./recorder.worklet");
  const stream = new Processor();
  stream.process([[new Float32Array(6400)]]);
  expect(postMessage.mock.results.map(({ value }) => value.start)).toEqual([2, 2.2]);
  postMessage.mockClear();
  const recorder = new Processor();
  recorder.process([[new Float32Array([0.5, -0.5])]]);
  expect(postMessage).not.toHaveBeenCalled();
  vi.stubGlobal("currentTime", 3);
  port.onmessage();
  expect(postMessage.mock.results.map(({ value }) => value)).toEqual([
    { pcm: new Int16Array([16384, -16384]), start: 2 },
    null,
  ]);
  expect(recorder.process([[new Float32Array(128)]])).toBe(false);
});
