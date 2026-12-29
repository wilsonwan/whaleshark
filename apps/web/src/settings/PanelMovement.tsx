import { savedSettings } from "@whaleshark/protocol";
import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSavedSetting } from "../saved-settings";
import { asksForLessMovement, useLessMovement } from "../theme";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Slider } from "../ui/Slider";
import { Tooltip } from "../ui/Tooltip";
import { SettingsRow } from "./SettingsGroup";

const restMs = 200;
const lessMovement = ["This system asks for less movement, so panels do not move."];

export function PanelMovement() {
  const [duration, setDuration] = useSavedSetting("panels.duration");
  const { min, max, initial } = savedSettings["panels.duration"];
  const asksForLess = useLessMovement();
  const [open, setOpen] = useState(true);
  const slider = useRef<HTMLInputElement>(null);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(rest.current), []);

  const turn = () => {
    clearTimeout(rest.current);
    setOpen((before) => !before);
  };
  const choose = (next: number) => {
    setDuration(next);
    clearTimeout(rest.current);
    rest.current = setTimeout(() => {
      if (!asksForLessMovement()) turn();
    }, restMs);
  };

  return (
    <SettingsRow
      name="Panel movement"
      description="How long the sidebar, the panes and folded lists take to open and close. Only on this computer."
      lines={asksForLess ? lessMovement : undefined}
      control={(id) => (
        <div className="flex max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-1">
            <div className="size-(--icon-button-size) shrink-0">
              {duration !== initial && (
                <IconButton
                  label="Panel movement: reset"
                  tooltip="Reset"
                  icon={<RotateCcw />}
                  onClick={() => {
                    slider.current?.focus();
                    choose(initial);
                  }}
                />
              )}
            </div>
            <Example open={open} onPress={turn} />
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <Slider
              ref={slider}
              aria-labelledby={id}
              className="w-36 min-w-0"
              min={min}
              max={max}
              step={10}
              value={duration}
              spoken={duration === 0 ? "No movement" : `${duration} milliseconds`}
              onValueChange={choose}
            />
            <span
              aria-hidden
              className="w-14 shrink-0 text-right text-small font-medium whitespace-nowrap tabular-nums"
            >
              {duration === 0 ? "None" : `${duration} ms`}
            </span>
          </div>
        </div>
      )}
    />
  );
}

/** A small window whose side pane moves as the panes of the app do. */
function Example({ open, onPress }: { open: boolean; onPress: () => void }) {
  return (
    <Tooltip content="Try panel movement">
      <button
        type="button"
        aria-label="Try panel movement"
        onClick={onPress}
        className="flex h-14 w-24 shrink-0 overflow-hidden rounded-row border border-line-strong bg-window p-1"
      >
        <span
          data-example-pane={open ? "open" : "closed"}
          className={cx(
            "h-full shrink-0 overflow-hidden",
            "transition-[width] duration-(--motion-panel) ease-out",
            open ? "w-1/3" : "w-0",
          )}
        >
          <span className="flex flex-col gap-1 p-1 pr-2">
            <span className="h-1 rounded-full bg-accent" />
            <span className="h-1 rounded-full bg-line-strong" />
            <span className="h-1 rounded-full bg-line-strong" />
          </span>
        </span>
        <span className="flex h-full min-w-0 flex-1 flex-col gap-1 rounded-mark bg-sheet p-1.5">
          <span className="h-1 w-1/2 rounded-full bg-fill-strong" />
          <span className="h-1 rounded-full bg-fill-strong" />
          <span className="h-1 rounded-full bg-fill-strong" />
        </span>
      </button>
    </Tooltip>
  );
}
