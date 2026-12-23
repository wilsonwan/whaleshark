import { Square, Volume2 } from "lucide-react";
import { useContext } from "react";
import { openSettings } from "../shell/overlays";
import { readSavedSetting } from "../saved-settings/store";
import { useVoice } from "./choice";
import { ReadingSession, usePlayerState, useReadAloud } from "./context";
import { spokenUnits } from "./speech";

export function ReadAloudButton({ item, text }: { item: string; text: string }) {
  const tools = useReadAloud();
  const where = useContext(ReadingSession);
  const state = usePlayerState();
  const voice = useVoice(where?.machine ?? "");
  if (!tools || !where) return null;
  const reading =
    state?.status !== "idle" &&
    state?.target?.session === where.session &&
    state.target.item === item;
  const label = reading ? "Stop reading" : "Read aloud";
  return (
    <button
      type="button"
      title={voice.ready || reading ? label : "Read aloud: choose a voice"}
      aria-label={label}
      aria-pressed={reading}
      onClick={() => {
        if (reading) return tools.player.stop();
        const chosen = voice.read();
        if (!chosen) return openSettings("read-aloud");
        tools.player.play({
          target: { session: where.session, item },
          units: spokenUnits(text, readSavedSetting("readAloud.skipCode")),
          ...chosen,
        });
      }}
      className="rounded-mark p-1 hover:bg-hover hover:text-primary"
    >
      {reading ? <Square className="size-3 stroke-[1.75]" /> : <Volume2 className="size-3.5" />}
    </button>
  );
}
