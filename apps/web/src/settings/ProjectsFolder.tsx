import { newProjectsFolder } from "@whaleshark/protocol";
import { useRef, useState } from "react";
import { PathText } from "../git";
import { FolderDialog } from "../projects";
import { Button } from "../ui/Button";
import { projectsFolder } from "./machine-settings";
import { useScope } from "./scope";
import { useSetting } from "./setting";
import { SettingRow } from "./SettingRows";

/** The folder of a computer that new folders and clones go into. */
export function ProjectsFolder() {
  const { all } = useScope();
  const state = useSetting(projectsFolder, true);
  const [isChoosing, setIsChoosing] = useState(false);
  const change = useRef<HTMLButtonElement>(null);
  if (!state.known) return null;
  const isDisabled = all || state.disabled;
  return (
    <>
      <SettingRow
        name="Folder"
        description={
          all ? (
            "Choose one connection to change this."
          ) : (
            <span className="wrap-anywhere">
              New folders and clones go into <PathText text={state.value ?? newProjectsFolder} />
            </span>
          )
        }
        state={state}
        control={(id) => (
          <div className="flex gap-2">
            <Button
              ref={change}
              aria-describedby={id}
              disabled={isDisabled}
              onClick={() => {
                state.forget();
                setIsChoosing(true);
              }}
            >
              Change…
            </Button>
            {state.value !== null && (
              <Button disabled={isDisabled} onClick={() => void state.write(null)}>
                Use default
              </Button>
            )}
          </div>
        )}
      />
      {isChoosing && !all && (
        <FolderDialog
          open
          picker={{
            title: "Folder for new projects",
            choose: (path) => {
              setIsChoosing(false);
              if (path !== undefined) void state.write(path);
            },
            focus: change,
          }}
          onClose={() => setIsChoosing(false)}
        />
      )}
    </>
  );
}
