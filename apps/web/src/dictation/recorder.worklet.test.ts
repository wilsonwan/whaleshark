import { afterEach, expect, test, vi } from "vite-plus/test";

afterEach(() => vi.unstubAllGlobals());

test("stopping the worklet flushes its last partial chunk before acknowledging", async () => {
  const postMessage = vi.fn();
  const port = { postMessage, onmessage: () => {} };
  let Processor!: new () => { process(inputs: Float32Array[][]): boolean };
  vi.stubGlobal(
    "AudioWorkletProcessor",
    class {
      port = port;
    },
  );
  vi.stubGlobal("sampleRate", 16000);
  vi.stubGlobal("registerProcessor", (_name: string, processor: typeof Processor) => {
    Processor = processor;
  });
  await import("./recorder.worklet");
  const recorder = new Processor();
  recorder.process([[new Float32Array([0.5, -0.5])]]);
  expect(postMessage).not.toHaveBeenCalled();
  port.onmessage();
  expect(postMessage.mock.calls.map(([data]) => data)).toEqual([
    new Int16Array([16384, -16384]),
    null,
  ]);
  expect(recorder.process([[new Float32Array(128)]])).toBe(false);
});
