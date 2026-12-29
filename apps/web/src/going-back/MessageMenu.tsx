import type { SessionPoint } from "@whaleshark/protocol";
import { Copy, Ellipsis, GitBranch, Pencil, Undo2 } from "lucide-react";
import { useContext, useRef } from "react";
import { Menu, MenuItem } from "../ui/Menu";
import { MessageActionsContext } from "./actions";
import type { Message } from "./store";

const filesStay = "The files stay as they are";

/** Keyed by the `filesStay` of a point. */
const reasons = new Map([
  ["no-repository", "this folder is not in a Git repository"],
  ["too-old", "copies are kept for the last 30 days and 50 turns"],
  ["not-kept", "there is no copy of them from before this message"],
  ["other-folder", "the session worked in another folder then"],
  ["trust-changed", "the trust in this folder has changed since"],
]);

function filesLine({ goBack, filesStay: why = "" }: SessionPoint) {
  if (goBack === "files") return "Also undoes the changes to files";
  const reason = reasons.get(why);
  return reason ? (
    <span className="block w-0 min-w-full">{`${filesStay}: ${reason}`}</span>
  ) : (
    filesStay
  );
}

/** The menu of a message that the person sent. Nothing when nothing can be done from it. */
export function MessageMenu({ message, onCopy }: { message: Message; onCopy: () => void }) {
  const actions = useContext(MessageActionsContext);
  const moved = useRef(false);
  const point = actions?.points.get(message.id);
  if (!actions || !point) return null;
  const { edit, goBack, copy } = point;
  const leave = (action: () => void) => () => {
    moved.current = true;
    action();
  };
  return (
    <Menu
      align="end"
      onOpenChange={(open) => {
        if (open) moved.current = false;
      }}
      finalFocus={() => !moved.current}
      trigger={
        <button
          type="button"
          title="More"
          aria-label="More"
          className="rounded-mark p-1 hover:bg-hover hover:text-primary data-popup-open:bg-hover data-popup-open:text-primary"
        >
          <Ellipsis className="size-3.5" />
        </button>
      }
    >
      {message.text && (
        <MenuItem icon={<Copy />} onClick={onCopy}>
          Copy
        </MenuItem>
      )}
      {edit && (
        <MenuItem icon={<Pencil />} onClick={leave(() => actions.edit(message))}>
          Edit and send again
        </MenuItem>
      )}
      {goBack && (
        <MenuItem
          icon={<Undo2 />}
          detail={filesLine(point)}
          onClick={leave(() => actions.goBack(message))}
        >
          Go back to here
        </MenuItem>
      )}
      {copy && (
        <MenuItem icon={<GitBranch />} onClick={leave(() => actions.copy(message.id))}>
          New session from here
        </MenuItem>
      )}
    </Menu>
  );
}
