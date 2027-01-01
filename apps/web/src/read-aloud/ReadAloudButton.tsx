import { Square, Volume2 } from "lucide-react";
import { useContext } from "react";
import { openSettings } from "../shell/overlays";
import { readSavedSetting } from "../saved-settings/store";
import { useVoice } from "./choice";
import { ReadingSession, useReading, useReadAloud } from "./context";
import { selectedAnswer, selectedStart } from "./positions";
import { spokenUnits } from "./speech";

export function ReadAloudButton({ item, text }: { item: string; text: string }) {
  const tools = useReadAloud();
  const where = useContext(ReadingSession);
  const reading = useReading(where?.session, item);
  const voice = useVoice(where?.machine ?? "");
  if (!tools || !where) return null;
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

export function useReadFromHere(where: { machine: string; session: string }) {
  const tools = useReadAloud();
  const voice = useVoice(where.machine);
  return (range: Range) => {
    const answer = selectedAnswer(range);
    if (!tools || !answer) return;
    const { player } = tools;
    const { item, article, text } = answer;
    const { session } = where;
    const current = player.current();
    const same = current?.target.session === session && current.target.item === item;
    const units = same ? current.units : spokenUnits(text, readSavedSetting("readAloud.skipCode"));
    const start = selectedStart(article, units, range);
    if (!start) return;
    return () => {
      if (same && current === player.current()) return player.jump(start);
      const chosen = voice.read();
      if (!chosen) return openSettings("read-aloud");
      player.play({ target: { session, item }, units, start, ...chosen });
    };
  };
}
