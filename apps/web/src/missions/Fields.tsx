import { missionLimits } from "@whaleshark/protocol";
import { X } from "lucide-react";
import type { Ref } from "react";
import { commandById, runCommand } from "../commands";
import { ProjectIcon } from "../projects";
import { FieldError } from "../schedules";
import type { Project } from "../sessions";
import { Button } from "../ui/Button";
import { cx, fieldLook } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";

export interface Basics {
  title: string;
  icon: string;
  goal: string;
  /** The ids of its folders as the app has them. */
  folders: readonly string[];
}

export type Problems = Partial<Record<keyof Basics | "coordinator" | "worker", string>>;

const long = (text: string, limit: number) => Array.from(text.trim()).length > limit;

/** What the basics of a project still lack. */
export function check({ title, icon, goal, folders }: Basics): Problems {
  return {
    ...(!title.trim() && { title: "Give it a title." }),
    ...(long(title, missionLimits.title) && { title: "The title is too long." }),
    ...(long(icon, missionLimits.icon) && { icon: "Take one emoji." }),
    ...(!goal.trim() && { goal: "Say what the goal is." }),
    ...(long(goal, missionLimits.goal) && {
      goal: `The goal is longer than ${missionLimits.goal} characters.`,
    }),
    ...(!folders.length && { folders: "Choose a folder to work in." }),
    ...(folders.length > missionLimits.folders && {
      folders: `Take ${missionLimits.folders} folders at most.`,
    }),
  };
}

export function BasicFields({
  value: { title, icon, goal, folders },
  projects,
  problems,
  titleRef,
  onChange,
}: {
  value: Basics;
  /** The folders on its computer. */
  projects: readonly Project[];
  problems: Problems;
  titleRef?: Ref<HTMLInputElement>;
  onChange: (value: Partial<Basics>) => void;
}) {
  const left = projects.filter(({ id }) => !folders.includes(id));
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <div className="flex gap-2">
          <Input
            aria-label="Icon"
            placeholder="🌱"
            className="w-12! text-center"
            value={icon}
            onChange={(event) => onChange({ icon: event.target.value.trim() })}
          />
          <Input
            ref={titleRef}
            aria-label="Title"
            placeholder="Title"
            value={title}
            onChange={(event) => onChange({ title: event.target.value })}
          />
        </div>
        <FieldError error={problems.title ?? problems.icon} />
      </div>
      <div className="flex flex-col gap-1.5">
        <textarea
          aria-label="Goal"
          placeholder="What is true when it is done?"
          className={cx(
            fieldLook,
            "field-sizing-content max-h-80 min-h-24 w-full resize-y px-3 py-2",
          )}
          value={goal}
          onChange={(event) => onChange({ goal: event.target.value })}
        />
        <FieldError error={problems.goal} />
      </div>
      <div role="group" aria-label="Folders" className="flex flex-col gap-1">
        {folders.map((id) => {
          const name = projects.find((project) => project.id === id)?.name ?? "Unknown folder";
          return (
            <div key={id} className="flex min-h-8.5 items-center gap-2.5 pl-3">
              <ProjectIcon project={id} name={name} />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <IconButton
                label={`Take out ${name}`}
                icon={<X />}
                onClick={() => onChange({ folders: folders.filter((folder) => folder !== id) })}
              />
            </div>
          );
        })}
        {left.length > 0 ? (
          <Select
            aria-label="Add a folder"
            placeholder={folders.length ? "Add another folder" : "Choose a folder"}
            items={left.map(({ id, name }) => ({
              value: id,
              label: name,
              icon: <ProjectIcon project={id} name={name} />,
            }))}
            value={null}
            onValueChange={(id) => onChange({ folders: [...folders, id] })}
          />
        ) : (
          !folders.length && (
            <Button onClick={() => runCommand(commandById("project.add"))}>Add a folder</Button>
          )
        )}
        <FieldError error={problems.folders} />
      </div>
    </>
  );
}
