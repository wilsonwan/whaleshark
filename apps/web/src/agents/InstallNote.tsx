import { ChevronRight } from "lucide-react";
import { useCopy } from "../help";
import type { Agent } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { Setups } from "./runs";
import { offers, unattended } from "./setup";
import { Output } from "./Output";

/** What the agent's install is doing, in a few words, or null when none is under way. */
export function installWords(setups: Setups, agent: Agent, agents: readonly Agent[]) {
  const install = setups.installing(agent.id);
  if (!install) return null;
  if (install !== "starting") {
    if (install.stopping) return "Stopping…";
    if (install.summary.waiting) {
      const first = setups.first();
      const name = agents.find(({ id }) => id === first)?.name;
      return name ? `Waiting for ${name}` : "Waiting…";
    }
  }
  return agent.state === "outdated" ? "Updating…" : "Installing…";
}

function Details({ agent, log }: { agent: Agent; log: string }) {
  const [copied, copy] = useCopy();
  const install = agent.setup?.install;
  return (
    <details className="group">
      <summary className="flex w-fit cursor-default items-center gap-1 text-small text-muted">
        <ChevronRight aria-hidden className="size-3.5 transition-transform group-open:rotate-90" />
        Details
      </summary>
      <div className="flex flex-col gap-2 pt-2 text-left">
        {install?.command && (
          <p className="font-code text-code text-muted wrap-anywhere select-text">
            <Revealed text={install.command} />
          </p>
        )}
        {log && <Output text={log} />}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            size="small"
            onClick={() => void copy([install?.command, log].filter(Boolean).join("\n\n"))}
          >
            {copied ? "Copied" : "Copy"}
          </Button>
          {install && (
            <a
              className="text-small underline"
              href={install.docs}
              target="_blank"
              rel="noreferrer"
            >
              Instructions for {agent.name}
            </a>
          )}
        </div>
      </div>
    </details>
  );
}

/** Below the agent: why its last install did not work, and the closed details of an install. */
export function InstallNote({
  agent,
  setups,
  className,
  computer,
}: {
  agent: Agent;
  setups: Setups;
  className?: string;
  computer?: string;
}) {
  const install = setups.installing(agent.id);
  const failure = offers(agent).install && !install ? setups.installFailure(agent.id) : undefined;
  const run = install === "starting" || !unattended(agent) ? undefined : install;
  if (!failure && !run) return null;
  return (
    <div className={cx("flex flex-col gap-1", className)}>
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {computer && computer + " · "}
          {failure.reason ?? `${agent.name} was not installed. Details says more.`}
        </p>
      )}
      {run?.error && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {computer && computer + " · "}
          {run.error}
        </p>
      )}
      {!failure?.refused && <Details agent={agent} log={failure?.log ?? run?.text ?? ""} />}
    </div>
  );
}
