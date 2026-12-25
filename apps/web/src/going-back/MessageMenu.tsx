import { Copy, Ellipsis, GitBranch, Pencil, Undo2 } from "lucide-react";
import { useContext, useRef } from "react";
import { Menu, MenuItem } from "../ui/Menu";
import { MessageActionsContext } from "./actions";
import type { Message } from "./store";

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
          detail={
            goBack === "files" ? "Also undoes the changes to files" : "The files stay as they are"
          }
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
