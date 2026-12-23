import { Copy, Trash2 } from "lucide-react";
import { MenuItem } from "../ui/Menu";

/** What "…" beside an automation offers, and a right click on its row. */
export function MoreItems({
  waiting,
  disabled,
  duplicate,
  remove,
}: {
  /** Whether its script waits on an older server, which cannot take a copy of it. */
  waiting: boolean;
  disabled: boolean;
  duplicate: () => void;
  remove: () => void;
}) {
  return (
    <>
      <MenuItem icon={<Copy />} disabled={disabled || waiting} onClick={duplicate}>
        Duplicate
      </MenuItem>
      <MenuItem icon={<Trash2 />} disabled={disabled} onClick={remove}>
        Delete
      </MenuItem>
    </>
  );
}
