import { useId, useLayoutEffect, useRef } from "react";
import { Button } from "../ui/Button";
import { cx, fieldLook } from "../ui/classes";
import type { SuggestedDesk } from "./start-suggested";
import type { TaskView } from "./suggested-tasks";
import { useSteady } from "./use-steady";

/** A press on the card. It counts only when the card stood still before it. */
export type Press = (act: () => void) => (event: { detail: number }) => void;

const none: TaskView = { text: "", isChanged: false, isConflict: false, problem: "" };

/** The whole task of a suggested thread, which can be changed before the start. */
export function SuggestedTask({
  desk,
  thread,
  title,
  isAway,
  isPaused,
  press,
  onStart,
  onClose,
  onGrow,
}: {
  desk: SuggestedDesk;
  thread: string;
  title: string;
  isAway: boolean;
  isPaused: boolean;
  press: Press;
  onStart: () => void;
  onClose: () => void;
  /** Called after the person changed how high the box is. */
  onGrow: () => void;
}) {
  const { text, isChanged, isConflict, problem, isKnown } = useSteady(desk.subscribe, () => {
    const view = desk.tasks.view(thread);
    return { ...(view ?? none), isKnown: view !== undefined };
  });
  const problemId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const isOff = isAway || isPaused;
  const cannot = isOff || !!problem;
  useLayoutEffect(() => {
    if (box.current === document.activeElement) onGrow();
  }, [text, onGrow]);
  if (!isKnown) return <p className="text-small text-muted">Reading the task…</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <textarea
        ref={box}
        data-task-box=""
        aria-label={`Task of ${title}`}
        aria-invalid={!!problem}
        aria-describedby={problem || isConflict ? problemId : undefined}
        value={text}
        readOnly={isPaused}
        rows={3}
        onChange={(event) => desk.tasks.write(thread, event.target.value)}
        onKeyDown={(event) => {
          // While an input method composes text, Enter and Escape belong to it.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            if (!event.repeat && !cannot) onStart();
          }
        }}
        className={cx(
          fieldLook,
          "field-sizing-content max-h-80 min-h-19 w-full resize-none px-3 py-2 wrap-anywhere",
        )}
      />
      {(problem || isConflict) && (
        <p id={problemId} className="text-small text-error">
          {problem || "The task was changed elsewhere."}
        </p>
      )}
      <div className="flex min-w-0 flex-wrap gap-1.5">
        <Button
          size="small"
          variant="primary"
          disabled={cannot}
          focusableWhenDisabled
          onClick={press(onStart)}
        >
          Start
        </Button>
        {isConflict ? (
          <>
            <Button size="small" onClick={press(() => desk.tasks.takeOther(thread))}>
              Take the other one
            </Button>
            <Button
              size="small"
              disabled={cannot}
              focusableWhenDisabled
              onClick={press(() => void desk.save(thread, true))}
            >
              Keep mine
            </Button>
          </>
        ) : (
          isChanged && (
            <>
              <Button
                size="small"
                disabled={cannot}
                focusableWhenDisabled
                onClick={press(() => void desk.save(thread))}
              >
                Save
              </Button>
              <Button
                size="small"
                variant="quiet"
                disabled={isPaused}
                focusableWhenDisabled
                onClick={press(() => desk.tasks.undo(thread))}
              >
                Undo changes
              </Button>
            </>
          )
        )}
      </div>
    </div>
  );
}
