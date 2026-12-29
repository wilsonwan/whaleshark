import { missionLimits } from "@whaleshark/protocol";
import { useRef, type KeyboardEvent } from "react";
import { cx } from "../../ui/classes";
import { Input } from "../../ui/Input";
import { Failure } from "../rows";
import { ChangedElsewhere } from "./ChangedElsewhere";
import { useSettings } from "./context";
import { saveMission } from "./saving";
import { useDraft } from "./use-draft";

const named = (text: string) => text.trim() || undefined;

/** The name of the project. Enter and leaving save it, and Escape gives the old one back. */
export function NameField({ labelledBy }: { labelledBy: string }) {
  const { project, detail, isWide } = useSettings();
  const field = useRef<HTMLInputElement>(null);
  const { title } = detail.mission;
  const { draft, value, ...is } = useDraft("name", "Name", field, {
    text: title,
    limit: missionLimits.title,
    clean: named,
    save: (text, expected) => saveMission(project, { title: text }, { title: expected }),
  });
  function press(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void draft.save();
    } else if (event.key === "Escape" && is.isUnsaved) {
      event.preventDefault();
      event.stopPropagation();
      draft.discard();
    }
  }
  return (
    <div
      className={cx("flex min-w-0 flex-col gap-1.5", isWide && "w-72 max-w-full")}
      onBlur={is.onBlur}
    >
      <Input
        ref={field}
        aria-labelledby={labelledBy}
        value={value}
        readOnly={is.isOff}
        onChange={({ target }) =>
          draft.write(Array.from(target.value).slice(0, missionLimits.title).join(""))
        }
        onKeyDown={press}
      />
      <Failure>{is.failure}</Failure>
      {is.isStale && <ChangedElsewhere draft={draft} text={title} canSave={!is.isOff} />}
    </div>
  );
}
