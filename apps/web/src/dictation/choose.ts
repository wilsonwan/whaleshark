import type { Microphone } from "./microphone";
import type { Desktop } from "../desktop/desktop";
import { createDictationServerSource } from "./server-source";
import type { DictationSource } from "./source";

export function chooseDictationSource(
  desktop: Desktop,
  mock: () => DictationSource,
): DictationSource {
  if (!desktop.server) return mock();
  const source = createDictationServerSource(desktop.server);
  if (desktop.microphoneDenied) source.microphoneDenied = desktop.microphoneDenied;
  if (
    typeof window !== "undefined" &&
    "smokeMicrophone" in window &&
    window.smokeMicrophone === true
  ) {
    void checkRecorder(source.microphone)
      .catch(() => false)
      .then((passed) => {
        document.documentElement.dataset.microphone = passed ? "passed" : "failed";
      });
  }
  return source;
}

async function checkRecorder(microphone: Microphone) {
  let count = 0;
  let complete: (ok: boolean) => void;
  const result = new Promise<boolean>((resolve) => {
    complete = resolve;
  });
  const stop = await microphone.start(
    "",
    (chunk) => {
      if (chunk.length !== 3200) complete(false);
      else if (++count === 2) complete(true);
    },
    () => complete(false),
    new AbortController().signal,
  );
  const passed = await result;
  await stop();
  return passed;
}
