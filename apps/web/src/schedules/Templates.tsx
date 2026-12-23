import { FileCode, Sparkles } from "lucide-react";
import { MenuItem } from "../ui/Menu";
import type { Draft } from "./Editor";
import { localZone } from "./form";
import { templates, templateTime, type Template } from "./template-list";
import { whenText } from "./timing";

export function draftOf(template: Template, now = Date.now(), zone = localZone()): Draft {
  return {
    name: template.name,
    prompt: template.prompt,
    time: templateTime(template.when, now, zone),
    target: template.target,
    worktree: template.worktree,
    ...(template.script && { script: template.script }),
  };
}

export function TemplateGrid({ choose }: { choose: (draft: Draft) => void }) {
  const now = Date.now();
  return (
    <ul
      aria-label="Templates"
      className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2"
    >
      {templates.map((template) => (
        <li key={template.id} className="flex">
          <button
            type="button"
            className="flex min-w-0 flex-1 flex-col items-start gap-1 rounded-card bg-fill p-3 text-left hover:bg-hover focus-visible:outline-line-strong"
            onClick={() => choose(draftOf(template))}
          >
            <span className="font-medium">{template.name}</span>
            <span className="text-small text-muted">{template.line}</span>
            <span className="mt-auto flex items-center gap-1 pt-1 text-meta text-subtle">
              {whenText(templateTime(template.when, now, localZone()), now)}
              {template.script && (
                <FileCode aria-label="With a check script" className="size-3.5 shrink-0" />
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function TemplateItems({ choose }: { choose: (draft: Draft) => void }) {
  const now = Date.now();
  return templates.map((template) => (
    <MenuItem
      key={template.id}
      icon={<Sparkles />}
      detail={`${template.line} · ${whenText(templateTime(template.when, now, localZone()), now)}`}
      onClick={() => choose(draftOf(template))}
    >
      {template.name}
    </MenuItem>
  ));
}
