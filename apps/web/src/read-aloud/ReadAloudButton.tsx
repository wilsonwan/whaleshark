import { Square, Volume2 } from "lucide-react";
import { useContext, useSyncExternalStore } from "react";
import { openSettings } from "../shell/overlays";
import { deviceVoice, readChoice, useReadAloudChoice } from "./choice";
import { ReadingSession, usePlayerState, useReadAloud } from "./context";
import { deviceSpeech, voiceFor } from "./device";
import type { ReadAloudSource } from "./source";
import { spokenUnits } from "./speech";

const never = () => () => {};
const none = () => undefined;

/** Whether the chosen voice can read now. */
export function useVoiceReady(source: ReadAloudSource | undefined, from: string): boolean {
  const status = useSyncExternalStore(
    source?.subscribe ?? never,
    source?.status ?? none,
    source?.status ?? none,
  );
  if (from === deviceVoice)
    return voiceFor(deviceSpeech()?.getVoices() ?? [], readChoice().deviceVoice) !== undefined;
  return status?.status === "available" && status.state.model.download.state === "ready";
}

export function ReadAloudButton({ item, text }: { item: string; text: string }) {
  const tools = useReadAloud();
  const where = useContext(ReadingSession);
  const choice = useReadAloudChoice();
  const state = usePlayerState();
  const ready = useVoiceReady(tools?.sourceFor(choice.from), choice.from);
  if (!tools || !where) return null;
  const reading =
    state?.status !== "idle" &&
    state?.target?.session === where.session &&
    state.target.item === item;
  const label = reading ? "Stop reading" : "Read aloud";
  return (
    <button
      type="button"
      title={ready || reading ? label : "Read aloud: choose a voice"}
      aria-label={label}
      aria-pressed={reading}
      onClick={() => {
        if (reading) return tools.player.stop();
        if (!ready) return openSettings("read-aloud");
        const { from, modelVoice, deviceVoice: device, speed, skipCode } = readChoice();
        tools.player.play({
          target: { session: where.session, item },
          units: spokenUnits(text, skipCode),
          from,
          voice: from === deviceVoice ? device : modelVoice,
          speed,
        });
      }}
      className="rounded-mark p-1 hover:bg-hover hover:text-primary [@media(hover:hover)]:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 aria-pressed:opacity-100"
    >
      {reading ? <Square className="size-3 stroke-[1.75]" /> : <Volume2 className="size-3.5" />}
    </button>
  );
}
