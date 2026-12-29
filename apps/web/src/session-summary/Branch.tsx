import { Copy, Files, Folder, GitBranch } from "lucide-react";
import { useRef, useState } from "react";
import { PathText, plainText, useSessionFolderStatus } from "../git";
import { showToolsTab, useToolsPaneBeside } from "../shell";
import type { Session } from "../sessions";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { WorktreeItems } from "../worktrees";
import { LineButton } from "./Line";
import { useShowBeside } from "./show-beside";

/** The branch a session works on. Press it for its folder and what can be done with it. */
export function Branch({ session }: { session: Session }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { folder, branch, worktree } = useSessionFolderStatus(session);
  const [copied, setCopied] = useState(false);
  const isPage = useToolsPaneBeside();
  const showBeside = useShowBeside(session);
  if (!branch && !folder) return null;
  return (
    <Menu
      align="end"
      onOpenChange={(open) => open && setCopied(false)}
      trigger={
        <LineButton
          ref={trigger}
          icon={branch ? <GitBranch /> : <Folder />}
          end={worktree ? "worktree" : undefined}
          aria-label={branch ? "Branch " + plainText(branch) : "Folder"}
          title={plainText(branch ?? folder ?? "")}
        >
          <PathText text={branch ?? folder ?? ""} />
        </LineButton>
      }
    >
      {folder && (
        <p className="px-2.5 py-1.5 text-small text-muted wrap-anywhere">
          <PathText text={folder} />
        </p>
      )}
      <MenuItem
        icon={<Copy />}
        disabled={!folder}
        closeOnClick={false}
        onClick={() => {
          if (!folder) return;
          void navigator.clipboard.writeText(folder).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? "Copied" : "Copy path"}
      </MenuItem>
      <MenuItem icon={<Files />} onClick={() => showBeside(() => showToolsTab("files"))}>
        Show files
      </MenuItem>
      {isPage && (
        <>
          <MenuSeparator />
          <WorktreeItems session={session} invoker={() => trigger.current} />
        </>
      )}
    </Menu>
  );
}
