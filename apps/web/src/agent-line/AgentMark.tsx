import antigravity from "@lobehub/icons-static-svg/icons/antigravity-color.svg";
import claudecode from "@lobehub/icons-static-svg/icons/claude-color.svg";
import codex from "@lobehub/icons-static-svg/icons/openai.svg";
import copilot from "@lobehub/icons-static-svg/icons/githubcopilot.svg";
import grok from "@lobehub/icons-static-svg/icons/grok.svg";
import opencode from "@lobehub/icons-static-svg/icons/opencode.svg";
import pi from "../new-session/pi.svg";
import { Bot } from "lucide-react";
import { cx } from "../ui/classes";
const marks = new Map(
  Object.entries({ antigravity, claudecode, codex, copilot, grok, opencode, pi }),
);

export function AgentMark({ agent, size = "size-4" }: { agent: string; size?: string }) {
  const src = marks.get(agent);
  const className = cx(size, "shrink-0");
  if (!src) return <Bot aria-hidden className={className} />;
  if (src === pi) return <img alt="" className={cx(className, "scale-[1.7]")} src={src} />;
  if (src === antigravity || src === claudecode)
    return <img alt="" className={className} src={src} />;
  return (
    <span
      aria-hidden
      className={cx(className, "inline-block bg-current")}
      style={{ mask: `url("${src}") center / contain no-repeat` }}
    />
  );
}
