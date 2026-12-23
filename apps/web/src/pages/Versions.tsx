import { ChevronLeft, ChevronRight } from "lucide-react";
import { plainText } from "../git";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { placeOfVersion, type Visual, type Visuals } from "./visuals";

/** Steps through the versions of a visual that has more than one. */
export function Versions({ visuals, visual }: { visuals: Visuals; visual: Visual }) {
  const { place, versions } = placeOfVersion(visual);
  if (versions < 2 || visual.removed) return null;
  return (
    <span role="group" aria-label="Versions" className="flex shrink-0 items-center text-muted">
      <IconButton
        label="Earlier version"
        icon={<ChevronLeft />}
        disabled={place === 1}
        focusableWhenDisabled
        onClick={() => visuals.step(visual, -1)}
      />
      <span aria-live="polite" className="text-small tabular-nums">
        {place} of {versions}
      </span>
      <IconButton
        label="Later version"
        icon={<ChevronRight />}
        disabled={place === versions}
        focusableWhenDisabled
        onClick={() => visuals.step(visual, 1)}
      />
    </span>
  );
}

export function VersionProblem({ visual, className }: { visual: Visual; className?: string }) {
  if (visual.problem === undefined) return null;
  return (
    <p role="alert" className={cx("text-small text-error wrap-anywhere", className)}>
      Could not go back to this one. {plainText(visual.problem)}
    </p>
  );
}
