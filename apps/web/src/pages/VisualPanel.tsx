import { Maximize2, X } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { VersionProblem, Versions } from "./Versions";
import { VisualBody } from "./VisualBody";
import { VisualMenu } from "./VisualMenu";
import { visualName, type Visual, type Visuals } from "./visuals";

export function VisualPanel({ visuals, visual }: { visuals: Visuals; visual: Visual }) {
  return (
    <figure
      data-visual={visual.page}
      aria-label={visualName(visual.title)}
      className="flex min-h-0 flex-1 flex-col"
    >
      <figcaption className="flex shrink-0 items-center gap-1 border-b border-line px-3 pb-2">
        <span className="min-w-0 flex-1 truncate font-medium">
          <Revealed text={visual.title} />
        </span>
        <Versions visuals={visuals} visual={visual} />
        <span data-visual-controls="" className="flex shrink-0">
          <IconButton
            label="Full screen"
            icon={<Maximize2 />}
            onClick={() => visuals.openFull(visual)}
          />
          <VisualMenu visuals={visuals} visual={visual} />
          <IconButton
            label="Bring it back"
            icon={<X />}
            onClick={() => visuals.bringBack(visual)}
          />
        </span>
      </figcaption>
      <VersionProblem visual={visual} className="px-3 pt-2" />
      <VisualBody visuals={visuals} visual={visual} place="beside" className="m-3">
        {(room) => <div className="relative m-3 min-h-0 flex-1">{room}</div>}
      </VisualBody>
    </figure>
  );
}
