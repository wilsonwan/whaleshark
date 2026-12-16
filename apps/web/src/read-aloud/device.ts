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
