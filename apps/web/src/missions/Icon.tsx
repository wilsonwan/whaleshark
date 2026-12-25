import { Waypoints } from "lucide-react";
import { cx } from "../ui/classes";

/** The picture the person gave a project, or the one of all projects. */
export function MissionIcon({ icon, className }: { icon: string; className?: string }) {
  return icon ? (
    <span
      aria-hidden
      className={cx(
        "flex size-(--sidebar-icon,1rem) shrink-0 items-center justify-center overflow-hidden text-ui leading-none",
        className,
      )}
    >
      {icon}
    </span>
  ) : (
    <Waypoints
      aria-hidden
      className={cx("size-(--sidebar-icon,1rem) shrink-0 stroke-[1.75]", className)}
    />
  );
}
