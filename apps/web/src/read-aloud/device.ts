import { useEffect, useState } from "react";

/** This device's speech, where the browser engine offers it. */
export function deviceSpeech(): SpeechSynthesis | undefined {
  return typeof speechSynthesis === "undefined" ? undefined : speechSynthesis;
}

function voices(): SpeechSynthesisVoice[] {
  try {
    return deviceSpeech()?.getVoices() ?? [];
  } catch {
    return [];
  }
}

/** This device's voices. Empty where it has none, or until the browser has listed them. */
export function useDeviceVoices(): SpeechSynthesisVoice[] {
  const [list, setList] = useState(voices);
  useEffect(() => {
    const speech = deviceSpeech();
    if (!speech) return;
    const update = () => setList(voices());
    update();
    speech.addEventListener("voiceschanged", update);
    return () => speech.removeEventListener("voiceschanged", update);
  }, []);
  return list;
}

type Voice = Pick<SpeechSynthesisVoice, "voiceURI" | "default" | "localService">;

/**
  The voice that reads aloud: the chosen one, else the device's default if it needs no network,
  else the first that needs none. Undefined when nothing was chosen and every voice needs the
  network, which leaves the choice to the browser engine.
*/
export function voiceFor<T extends Voice>(
  voices: readonly T[],
  chosen: string | null,
): T | undefined {
  return (
    voices.find((voice) => voice.voiceURI === chosen) ??
    voices.find((voice) => voice.default && voice.localService) ??
    voices.find((voice) => voice.localService)
  );
}
