import { ChevronRight } from "lucide-react";
import { useCopy } from "../help";
import type { Agent } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { Setups } from "./runs";
import { offers, titleFor, unattended } from "./setup";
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

/** Where an agent stands: `SetupActions` and `InstallNote` of one agent get the same. */
export type Look = "row" | "card" | "single";

/** Whether `SetupActions` shows a button that installs or updates the agent with a command. */
function hasInstallButton(setups: Setups, agent: Agent, look: Look) {
  return (
    setups.status !== "unsupported" &&
    !!offers(agent).install?.command &&
    !setups.installing(agent.id) &&
    !setups.active().some(({ summary }) => summary.agent === agent.id) &&
    !(look === "single" && agent.state === "unknown")
  );
}

/** What an install will run or, once it has begun, runs, with what it wrote. Closed at first. */
function InstallDetails({
  agent,
  log,
  planned,
  centred,
  on,
}: {
  agent: Agent;
  log: string;
  planned: boolean;
  centred: boolean;
  on: string;
}) {
  const [copied, copy] = useCopy();
  const install = agent.setup?.install;
  const words = planned ? "What will run" : "Details";
  return (
    <details className="group">
      <summary
        aria-label={planned ? `${words}: ${titleFor(agent, "install")}${on}` : undefined}
        className={cx(
          "flex w-fit cursor-default items-center gap-1 text-small text-muted",
          centred && "mx-auto",
        )}
      >
        <ChevronRight aria-hidden className="size-3.5 transition-transform group-open:rotate-90" />
        {words}
      </summary>
      <div className="flex flex-col gap-2 pt-2 text-left">
        {install?.preparation && <p className="text-small wrap-anywhere">{install.preparation}</p>}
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

/**
 * Below the agent: why its last install did not work, and what its button will run or, closed too,
 * the details of its install.
 */
export function InstallNote({
  agent,
  setups,
  look = "row",
  hasActions = true,
  className,
  computer,
}: {
  agent: Agent;
  setups: Setups;
  look?: Look;
  /** Whether `SetupActions` of the agent are beside it. */
  hasActions?: boolean;
  className?: string;
  computer?: string;
}) {
  const install = setups.installing(agent.id);
  const failure = offers(agent).install && !install ? setups.installFailure(agent.id) : undefined;
  const hasBegun = (!!install && unattended(agent)) || (!!failure && !failure.refused);
  const run = install === "starting" || !hasBegun ? undefined : install;
  const planned = !hasBegun && hasActions && hasInstallButton(setups, agent, look);
  if (!failure && !hasBegun && !planned) return null;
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
      {(hasBegun || planned) && (
        <InstallDetails
          agent={agent}
          log={failure?.log ?? run?.text ?? ""}
          planned={planned}
          centred={look === "card"}
          on={computer ? ` on ${computer}` : ""}
        />
      )}
    </div>
  );
}
