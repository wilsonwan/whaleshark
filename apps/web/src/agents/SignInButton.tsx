import { useState, useSyncExternalStore } from "react";
import { inSentence, useMachineName } from "../machines/name";
import { useAgentList } from "../new-session/agents";
import { useConnection, useSource, type Agent } from "../sessions";
import { Button } from "../ui/Button";
import { SetupDialog, type Selection } from "./SetupDialog";
import { setupsOf } from "./setups";

/** Signs in to the agent on the source's computer, in a window over the view it stands in. */
export function SignInButton({ agent, primary }: { agent: Agent; primary: boolean }) {
  const source = useSource();
  const connection = useConnection();
  const machine = connection.source === "server" ? (connection.state.machine ?? "") : "";
  const place = inSentence(useMachineName() ?? "this computer");
  const setups = setupsOf(source, machine);
  useSyncExternalStore(setups.subscribe, setups.snapshot, setups.snapshot);
  const { list, reload } = useAgentList(source);
  const [selection, select] = useState<Selection | null>(null);
  const run = setups.active().find((item) => item.summary.agent === agent.id);
  const reason = run ? null : setups.reason(agent.id, "signIn");
  return (
    <span title={reason ?? undefined}>
      <Button
        variant={primary ? "primary" : "default"}
        disabled={!!reason}
        aria-label={`Sign in to ${agent.name}`}
        onClick={() => select({ agent, action: run?.summary.action ?? "signIn", run })}
      >
        {run ? "Signing in…" : "Sign in"}
      </Button>
      {selection && (
        <SetupDialog
          key={selection.run?.summary.id ?? selection.action}
          setups={setups}
          selection={selection}
          machine={place}
          select={select}
          list={list}
          reload={reload}
        />
      )}
    </span>
  );
}
