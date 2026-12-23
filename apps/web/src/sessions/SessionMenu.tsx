import { Ellipsis, Workflow } from "lucide-react";
import type { ReactNode } from "react";
import { commandById, runCommand } from "../commands/registry";
import { showView } from "../history/history";
import { comingSoon } from "../shell/coming-soon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";

const ContinueIcon = comingSoon["continue-in"].icon;

export function ContinueInItem({ disabled = false }: { disabled?: boolean }) {
  return (
    <MenuItem
      icon={<ContinueIcon />}
      disabled={disabled}
      onClick={() => showView({ kind: "coming-soon", feature: "continue-in" })}
    >
      Continue in…
    </MenuItem>
  );
}

/** The menu in the header of a session. `children` are the items of its page. */
export function SessionMenu({ children }: { children?: ReactNode }) {
  return (
    <Menu trigger={<IconButton label="Session menu" icon={<Ellipsis />} className="order-3" />}>
      <MenuItem icon={<Workflow />} onClick={() => runCommand(commandById("session.subagents"))}>
        Show subagents
      </MenuItem>
      <ContinueInItem />
      {children}
    </Menu>
  );
}
