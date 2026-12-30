import { missionIconOf } from "@whaleshark/protocol";
import { Waypoints } from "lucide-react";
import { cx } from "../ui/classes";
import { iconPictures } from "../ui/icon-pictures";
import { inkOf } from "./looks";

/** The picture the person gave a project, or the one of all projects in the colour of this one. */
export function MissionIcon({
  icon,
  color,
  className,
}: {
  icon: string;
  color?: string;
  className?: string;
}) {
  const Picture = icon ? iconPictures[missionIconOf(icon)?.icon ?? ""] : Waypoints;
  return Picture ? (
    <Picture
      aria-hidden
      className={cx("size-(--sidebar-icon,1rem) shrink-0 stroke-[1.75]", className)}
      style={{ color: inkOf(color) }}
    />
  ) : (
    <span
      aria-hidden
      className={cx(
        "flex size-(--sidebar-icon,1rem) shrink-0 items-center justify-center overflow-hidden text-ui leading-none",
        className,
      )}
    >
      {icon}
    </span>
  );
}
