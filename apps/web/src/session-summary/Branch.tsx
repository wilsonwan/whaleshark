import { Copy, Files, Folder, GitBranch } from "lucide-react";
import { useRef, useState } from "react";
import { PathText, plainText } from "../git";
import { showToolsTab, useToolsPaneBeside } from "../shell";
import { type Session, useShowBeside } from "../sessions";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { WorktreeItems } from "../worktrees";
import { LineButton } from "./Line";

export function Branch({
  session,
  folder,
  branch,
  worktree,
  project,
}: {
  session: Session;
  folder: string | null;
  branch?: string | null;
  worktree: boolean;
  project?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  const isPage = useToolsPaneBeside();
  const showBeside = useShowBeside(session);
  const detail = branch ?? folder;
  if (!detail && !project) return null;
  return (
    <Menu
      align="end"
      onOpenChange={(open) => open && setCopied(false)}
      trigger={
        <LineButton
          ref={trigger}
          data-summary-copy={!branch ? (folder ?? undefined) : undefined}
          data-copy-label="Copy path"
          icon={branch ? <GitBranch /> : <Folder />}
          end={worktree ? "worktree" : undefined}
          aria-label={branch ? "Branch " + plainText(branch) : "Folder"}
          title={plainText(detail ?? project ?? "")}
        >
          {project && (
            <span className="block truncate">
              <PathText text={project} />
            </span>
          )}
          {detail && (
            <span className={project ? "block truncate text-meta text-muted" : undefined}>
              <PathText text={detail} />
            </span>
          )}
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
