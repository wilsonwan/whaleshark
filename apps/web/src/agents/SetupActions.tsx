import { LoaderCircle, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { listAgents, listModels } from "../new-session";
import type { Agent } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { installWords } from "./InstallNote";
import type { Setups } from "./runs";
import { offers, titleFor, unattended, type Action } from "./setup";
import type { Selection } from "./SetupDialog";

export function checkAgent(setups: Setups, agent: Agent) {
  listAgents(setups.source, true, true);
  if (agent.capabilities.models || agent.acp) void listModels(setups.source, agent.id, "now");
}

export function InstallState({ words }: { words: string }) {
  return (
    <span role="status" className="flex items-center gap-1.5 text-small text-working">
      <LoaderCircle aria-hidden className="size-3.5 shrink-0 motion-safe:animate-spin" />
      {words}
    </span>
  );
}

/** What can be done to get the agent ready: at most one blue button, or the run under way. */
export function SetupActions({
  agent,
  agents,
  setups,
  select,
  look = "row",
  on = "",
}: {
  agent: Agent;
  agents: readonly Agent[];
  setups: Setups;
  select: (selection: Selection) => void;
  /**
   * On a `card` the button is only text. With `single` there is one, for what the state needs, and
   * its place says itself what an install is doing.
   */
  on?: string;
  look?: "row" | "card" | "single";
}) {
  const pressed = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const words = installWords(setups, agent, agents);
  useEffect(() => {
    if (!pressed.current || !cancel.current || cancel.current.disabled) return;
    pressed.current = false;
    if (document.activeElement === document.body) cancel.current.focus();
  });
  const check = agent.state === "unknown" && (
    <Button onClick={() => checkAgent(setups, agent)}>Check again{on}</Button>
  );
  const single = look === "single";
  if (setups.status === "unsupported") return check;
  if (words && unattended(agent)) {
    const run = setups.installing(agent.id);
    const stoppable = run !== undefined && run !== "starting" && run.summary.state === "running";
    return (
      <div className="flex items-center gap-1.5">
        {!single && <InstallState words={words} />}
        <IconButton
          ref={cancel}
          label={`Cancel the install of ${agent.name}${on}`}
          icon={<X />}
          disabled={!stoppable || run.stopping}
          onClick={() => stoppable && void setups.control(run)}
        />
      </div>
    );
  }
  const run = setups.active().find((item) => item.summary.agent === agent.id);
  if (run) {
    const { action } = run.summary;
    const label = action === "install" ? "Installing…" : "Signing in…";
    return (
      <Button onClick={() => select({ agent, action, run })}>
        {label}
        {on}
      </Button>
    );
  }
  const { install, signIn } = offers(agent);
  if (single && check) return check;
  const failed = !!install && !!setups.installFailure(agent.id);
  async function begin() {
    pressed.current = true;
    const result = await setups.start({ agent: agent.id, action: "install" }, unattended(agent));
    if (result?.ok && !unattended(agent)) select({ agent, action: "install", run: result.value });
  }
  function start(action: Action, label: string, needed: boolean) {
    const reason = setups.reason(agent.id, action, unattended(agent));
    const again = action === "install" && failed;
    return (
      <div className="flex items-center" title={reason ?? undefined}>
        <Button
          variant={needed && !single ? "primary" : "default"}
          className={cx(look === "card" && "bg-transparent! text-accent!")}
          disabled={!!reason}
          onClick={() => (action === "install" ? void begin() : select({ agent, action }))}
          aria-label={`${again ? "Try again: " : ""}${titleFor(agent, action)}${on}`}
        >
          {again ? "Try again" : label}
          {on}
        </Button>
      </div>
    );
  }
  return (
    <>
      {check}
      {install &&
        (install.command ? (
          start(
            "install",
            agent.state === "outdated" ? "Update" : "Install",
            agent.state === "outdated",
          )
        ) : (
          <a className="text-small underline" href={install.docs} target="_blank" rel="noreferrer">
            How to install {agent.name}
            {on}
          </a>
        ))}
      {signIn &&
        (agent.state !== "ready" || agent.signInUnknown) &&
        start("signIn", "Sign in", agent.state === "signed-out")}
    </>
  );
}
