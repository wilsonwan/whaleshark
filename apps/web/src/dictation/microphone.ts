import { sampleRateHz } from "./pcm";
import { default as workletUrl } from "./recorder.worklet.ts?worker&url";

export interface Microphone {
  inputs(): Promise<{ value: string; label: string }[]>;
  watchInputs(refresh: () => void): () => void;
  /**
    Resolves to a stop function that delivers any final short chunk before it resolves. With
    `cancelEcho`, the browser engine removes the app's own sound and steady noise.
  */
  start(
    device: string,
    chunk: (pcm: Int16Array) => void,
    unplugged: () => void,
    signal: AbortSignal,
    cancelEcho?: boolean,
  ): Promise<() => Promise<void>>;
}

export const microphoneKey = "whaleshark.dictation.microphone";

export function loadMicrophone() {
  try {
    const id = globalThis.localStorage?.getItem(microphoneKey);
    if (typeof id === "string" && id.length <= 512) return id;
  } catch {
    return "";
  }
  return "";
}

export function saveMicrophone(id: string) {
  try {
    globalThis.localStorage?.setItem(microphoneKey, id);
  } catch {
    return;
  }
}

function audioContext() {
  try {
    return new AudioContext({ sampleRate: sampleRateHz });
  } catch {
    return new AudioContext();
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
  async start(device, chunk, unplugged, signal, cancelEcho = false) {
    if (!navigator.mediaDevices) throw new DOMException("Unavailable", "NotFoundError");
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: cancelEcho,
        noiseSuppression: cancelEcho,
        autoGainControl: false,
        ...(device && { deviceId: { ideal: device } }),
      },
    });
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
      node.port.onmessage = ({ data }: MessageEvent<Int16Array | null>) => {
        if (data === null) resolveDrain();
        else chunk(data);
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
