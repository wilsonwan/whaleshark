import { listAgents } from "../new-session";
import type { Agent, SessionSource } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Setups } from "./runs";
import { offers, titleFor, unattended, type Action } from "./setup";
import type { Selection } from "./SetupDialog";

const stores = new WeakMap<SessionSource, Setups>();

/** The setup runs of the source's machine, the same for each caller. */
export function setupsOf(source: SessionSource, machine: string): Setups {
  let setups = stores.get(source);
  if (!setups || setups.machine !== machine) {
    setups = new Setups(source, machine);
    stores.set(source, setups);
  }
  return setups;
}

/** What can be done to get the agent ready: at most one blue button, or the run under way. */
export function SetupActions({
  agent,
  setups,
  select,
  look = "row",
}: {
  agent: Agent;
  setups: Setups;
  select: (selection: Selection) => void;
  /** On a `card` the button is only text. With `single` there is one, for what the state needs. */
  look?: "row" | "card" | "single";
}) {
  const check = agent.state === "unknown" && (
    <Button onClick={() => listAgents(setups.source, true, true)}>Check again</Button>
  );
  const single = look === "single";
  if (setups.status === "unsupported") return check;
  const run = setups.active().find((item) => item.summary.agent === agent.id);
  if (run) {
    const { action } = run.summary;
    const label = run.summary.waiting
      ? "Waiting…"
      : action === "install"
        ? "Installing…"
        : "Signing in…";
    return <Button onClick={() => select({ agent, action, run })}>{label}</Button>;
  }
  const { install, signIn } = offers(agent);
  if (single && check) return check;
  async function begin() {
    const result = await setups.start({ agent: agent.id, action: "install" }, unattended(agent));
    if (!result) return;
    select({
      agent,
      action: "install",
      ...(result.ok ? { run: result.value } : { error: result.failure.message }),
    });
  }
  function start(action: Action, label: string, needed: boolean) {
    const reason = setups.reason(agent.id, action, unattended(agent));
    return (
      <div className="flex items-center" title={reason ?? undefined}>
        <Button
          variant={needed && !single ? "primary" : "default"}
          className={cx(look === "card" && "bg-transparent! text-accent!")}
          disabled={!!reason}
          onClick={() => (action === "install" ? void begin() : select({ agent, action }))}
          aria-label={titleFor(agent, action)}
        >
          {label}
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
          </a>
        ))}
      {signIn &&
        agent.state !== "ready" &&
        start("signIn", "Sign in", agent.state === "signed-out")}
    </>
  );
}
