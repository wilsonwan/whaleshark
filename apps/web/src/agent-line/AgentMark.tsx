import antigravity from "@lobehub/icons-static-svg/icons/antigravity-color.svg";
import claudecode from "@lobehub/icons-static-svg/icons/claude-color.svg";
import codex from "@lobehub/icons-static-svg/icons/openai.svg";
import copilot from "@lobehub/icons-static-svg/icons/githubcopilot.svg";
import grok from "@lobehub/icons-static-svg/icons/grok.svg";
import opencode from "@lobehub/icons-static-svg/icons/opencode.svg";
import pi from "../new-session/pi.svg";
import { Bot } from "lucide-react";
import { cx } from "../ui/classes";
import { useAgentColour } from "./looks";

const marks = new Map(
  Object.entries({ antigravity, claudecode, codex, copilot, grok, opencode, pi }),
);

/**
 * The mark of an agent. In a colour the person gave it, it is a plain shape in that colour, also
 * when the usual mark has several.
 */
export function AgentMark({ agent, size = "size-4" }: { agent: string; size?: string }) {
  const colour = useAgentColour(agent);
  const src = marks.get(agent);
  const className = cx(size, "shrink-0", src === pi && "scale-[1.7]");
  if (!src) return <Bot aria-hidden className={className} style={{ color: colour }} />;
  if (!colour && (src === pi || src === antigravity || src === claudecode))
    return <img alt="" className={className} src={src} />;
  return (
    <span
      aria-hidden
      className={cx(className, "inline-block bg-current")}
      style={{ mask: `url("${src}") center / contain no-repeat`, color: colour }}
    />
  );
}
