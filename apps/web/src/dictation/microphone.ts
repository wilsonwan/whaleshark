import { usedMicrophone } from "./microphones";
import { sampleRateHz } from "./pcm";
import { default as workletUrl } from "./recorder.worklet.ts?worker&url";

export interface Microphone {
  inputs(): Promise<{ value: string; label: string }[]>;
  watchInputs(refresh: () => void): () => void;
  /**
    Resolves to a stop function that delivers any final short chunk before it resolves. With
    `cancelEcho`, the browser engine removes the app's own sound and steady noise. `devices` are
    ids, best first: the first connected one is used, and the system's default when none is.
  */
  start(
    devices: readonly string[],
    chunk: (pcm: Int16Array, capturedAtMs?: number) => void,
    unplugged: () => void,
    signal: AbortSignal,
    cancelEcho?: boolean,
  ): Promise<() => Promise<void>>;
}

function audioContext() {
  try {
    return new AudioContext({ sampleRate: sampleRateHz });
  } catch {
    return new AudioContext();
  }
}

async function chooseDevice(devices: readonly string[]) {
  if (devices.length < 2) return devices[0];
  const present = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const inputs = present.filter(({ kind }) => kind === "audioinput");
  return (
    usedMicrophone(
      devices,
      inputs.map(({ deviceId }) => deviceId),
    ) ?? devices[0]
  );
}

/** The stream of the device, or of the system's default when the device is gone or not given. */
async function openStream(
  device: string | undefined,
  constraints: MediaTrackConstraints,
  signal: AbortSignal,
) {
  const media = navigator.mediaDevices;
  if (!device) return media.getUserMedia({ audio: constraints });
  try {
    // Chromium 156 and 159 open the system's default for an `ideal` id, even when it is connected.
    return await media.getUserMedia({ audio: { ...constraints, deviceId: { exact: device } } });
  } catch (error) {
    if ((error as Partial<Error>)?.name !== "OverconstrainedError") throw error;
    signal.throwIfAborted();
    return media.getUserMedia({ audio: constraints });
  }
}

export const browserMicrophone: Microphone = {
  async inputs() {
    const devices = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
    return devices
      .filter((d) => d.kind === "audioinput" && d.deviceId && d.label)
      .map((d) => ({ value: d.deviceId, label: d.label.replace(/\p{Cc}/gu, " ") }));
  },
  watchInputs(refresh) {
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", refresh);
  },
  async start(devices, chunk, unplugged, signal, cancelEcho = false) {
    if (!navigator.mediaDevices) throw new DOMException("Unavailable", "NotFoundError");
    const device = await chooseDevice(devices);
    signal.throwIfAborted();
    const constraints = {
      channelCount: 1,
      echoCancellation: cancelEcho,
      noiseSuppression: cancelEcho,
      autoGainControl: false,
    };
    const stream = await openStream(device, constraints, signal);
    let context: AudioContext | undefined;
    const tracks = stream.getTracks();
    const release = () => {
      for (const track of tracks.splice(0)) track.stop();
    };
    let port: MessagePort | undefined;
    let resolveDrain: () => void;
    const drained = new Promise<void>((resolve) => {
      resolveDrain = resolve;
    });
    async function close() {
      signal.removeEventListener("abort", abort);
      release();
      port?.close();
      port = undefined;
      resolveDrain();
      const audio = context;
      context = undefined;
      await audio?.close();
    }
    function abort() {
      void close().catch(() => {});
    }
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      const audio = audioContext();
      context = audio;
      await audio.audioWorklet.addModule(workletUrl);
      signal.throwIfAborted();
      await audio.resume();
      signal.throwIfAborted();
      const input = audio.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(audio, "dictation", { numberOfOutputs: 0 });
      port = node.port;
      node.port.onmessage = ({ data }: MessageEvent<{ pcm: Int16Array; start: number } | null>) => {
        if (data === null) resolveDrain();
        else chunk(data.pcm, performance.now() - (audio.currentTime - data.start) * 1000);
      };
      node.onprocessorerror = () => {
        resolveDrain();
        unplugged();
      };
      for (const track of tracks) track.onended = unplugged;
      input.connect(node);
      if (!stream.active) throw new DOMException("Disconnected", "AbortError");
      return async () => {
        release();
        port?.postMessage("stop");
        await drained;
        await close();
      };
    } catch (error) {
      await close();
      throw error;
    }
  },
};
