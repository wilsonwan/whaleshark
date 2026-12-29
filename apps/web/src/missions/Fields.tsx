import { missionLimits } from "@whaleshark/protocol";
import { useId, useState, type ComponentProps, type Ref } from "react";
import { FieldError } from "../schedules";
import { cx, fieldLook } from "../ui/classes";
import { Input } from "../ui/Input";
import { Popover } from "../ui/Popover";
import { Tooltip } from "../ui/Tooltip";
import { GoalExample } from "./GoalExample";
import { MissionIcon } from "./Icon";
import { IconPicker, type Look } from "./IconPicker";

export type Field =
  | "title"
  | "goal"
  | "folders"
  | "clones"
  | "files"
  | "coordinator"
  | "worker"
  | "rules";

/** What is wrong with each field, in words. */
export type Problems = Partial<Record<Field, string>>;

const long = (text: string, limit: number) => Array.from(text.trim()).length > limit;

/** What the basics of a project still lack. */
export function check(
  { title, goal, folders }: { title: string; goal: string; folders: readonly string[] },
  needs: { goal: boolean; folder: boolean },
): Problems {
  return {
    ...(!title.trim() && { title: "Give the project a name." }),
    ...(long(title, missionLimits.title) && { title: "The name is too long." }),
    ...(needs.goal && !goal.trim() && { goal: "Say what the goal is." }),
    ...(long(goal, missionLimits.goal) && {
      goal: `The goal is longer than ${missionLimits.goal} characters.`,
    }),
    ...(needs.folder && !folders.length && { folders: "Choose a folder to work in." }),
    ...(folders.length > missionLimits.folders && {
      folders: `Take ${missionLimits.folders} folders at most.`,
    }),
  };
}

export const wrongLook = "aria-invalid:ring-1 aria-invalid:ring-error aria-invalid:ring-inset";

const fields: readonly Field[] = [
  "title",
  "goal",
  "folders",
  "clones",
  "files",
  "coordinator",
  "worker",
  "rules",
];

/** Puts the focus into the first field with a problem. */
export function focusProblem(form: HTMLElement | null, problems: Problems) {
  const first = fields.find((field) => problems[field]);
  const place = form?.querySelector<HTMLElement>(`[data-field="${first}"]`);
  const target = place?.matches("input, textarea, button, [tabindex]")
    ? place
    : place?.querySelector<HTMLElement>("button");
  target?.focus();
}

/** The problems without that of a field that was changed. */
export const without = (problems: Problems, field: Field): Problems => {
  const { [field]: _, ...rest } = problems;
  return rest;
};

function LookButton(props: ComponentProps<"button">) {
  return (
    <Tooltip content="Icon and colour">
      <button
        {...props}
        type="button"
        aria-label="Icon and colour"
        className="absolute inset-y-1 left-1 z-1 flex w-7.5 items-center justify-center rounded-mark hover:bg-hover"
      />
    </Tooltip>
  );
}

export function NameField({
  title,
  look,
  hasColours,
  error,
  fieldRef,
  onTitle,
  onLook,
}: {
  title: string;
  look: Look;
  hasColours: boolean;
  error: string | undefined;
  fieldRef?: Ref<HTMLInputElement>;
  onTitle: (title: string) => void;
  onLook: (look: Partial<Look>) => void;
}) {
  const id = useId();
  const [isChoosing, setChoosing] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="self-start font-medium">
        Name
      </label>
      <div className="relative">
        <Popover
          label="Icon and colour"
          side="bottom"
          align="start"
          open={isChoosing}
          onOpenChange={setChoosing}
          trigger={
            <LookButton>
              <MissionIcon
                icon={look.icon}
                color={hasColours ? look.color : ""}
                className="size-4!"
              />
            </LookButton>
          }
        >
          <IconPicker {...look} hasColours={hasColours} onChoose={onLook} />
        </Popover>
        <Input
          ref={fieldRef}
          id={id}
          data-field="title"
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-problem` : undefined}
          className={cx("pl-10.5", wrongLook)}
          value={title}
          onChange={(event) => onTitle(event.target.value)}
        />
      </div>
      <FieldError id={`${id}-problem`} error={error} />
    </div>
  );
}

export function GoalField({
  goal,
  isOptional,
  error,
  onGoal,
}: {
  goal: string;
  isOptional: boolean;
  error: string | undefined;
  onGoal: (goal: string) => void;
}) {
  const id = useId();
  const [wasTyped, setTyped] = useState(goal !== "");
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex gap-1">
        <label htmlFor={id} className="font-medium">
          Goal
        </label>
        {isOptional && (
          <span id={`${id}-optional`} className="text-muted">
            (optional)
          </span>
        )}
      </div>
      <div className="relative flex">
        <textarea
          id={id}
          data-field="goal"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-problem` : isOptional ? `${id}-optional` : undefined}
          className={cx(
            fieldLook,
            wrongLook,
            "field-sizing-content max-h-60 min-h-19 w-full resize-y px-3 py-2",
          )}
          value={goal}
          onChange={(event) => {
            setTyped(true);
            onGoal(event.target.value);
          }}
        />
        {goal === "" && <GoalExample hasEnded={wasTyped} />}
      </div>
      <FieldError id={`${id}-problem`} error={error} />
    </div>
  );
}
