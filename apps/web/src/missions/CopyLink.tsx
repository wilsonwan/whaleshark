import { Check, Link } from "lucide-react";
import { useState } from "react";
import { MenuItem } from "../ui/Menu";
import { copyLink, type Project } from "./acts";
import type { ProjectDoing } from "./ProjectItems";

/**
 * Puts the link to a project on the clipboard, which needs no computer. It says so until the menu
 * closes. Its spoken name stays, so that a screen reader hears "Copied" once, from the status.
 */
export function CopyLink({
  project,
  copies,
}: {
  project: Project;
  copies: ProjectDoing["copies"];
}) {
  const [isCopied, setCopied] = useState(false);
  const copy = () => {
    const work = copyLink(project);
    copies(work);
    void work.then((failure) => setCopied(!failure));
  };
  return (
    <MenuItem
      icon={isCopied ? <Check /> : <Link />}
      letter="C"
      closeOnClick={false}
      aria-label="Copy link"
      onClick={copy}
    >
      <span role="status">{isCopied ? "Copied" : "Copy link"}</span>
    </MenuItem>
  );
}
