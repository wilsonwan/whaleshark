import { useState } from "react";
import { focusComposer } from "../composer/focus";
import { newSessionKey } from "../composer/drafts";
import { useListAgentsWhenShown, useOfferedAgents } from "../new-session/agents";
import { startingProject } from "../new-session/choose";
import { memoryFor, newMachine } from "../new-session/memory";
import { proposalBlocked, proposeMessage, replacesMessage } from "../new-session/propose";
import { useSource, useSourceState } from "../sessions/data";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Select";

export const firstWords = "Make an automation that ";
const names = new Intl.ListFormat("en", { type: "conjunction" });

export function CreateWithAgent({
  unavailable,
  close,
  focus,
}: {
  unavailable: boolean;
  close: () => void;
  focus: () => HTMLElement | null;
}) {
  const source = useSource();
  const state = useSourceState();
  const machine = source.machineId ?? newMachine();
  const projects =
    state?.projects.filter((p) => !source.forMachine || p.machine === source.machineId) ?? [];
  const [chosen, choose] = useState<string | null>(null);
  const project = startingProject(projects, chosen ?? memoryFor(machine).project);
  const { list } = useOfferedAgents(source);
  useListAgentsWhenShown(source, "schedules");
  const without =
    list.status === "listed"
      ? list.agents.filter((agent) => agent.state === "ready" && agent.tools === false)
      : [];
  const [problem, report] = useState<string>();
  function open() {
    if (!project) return;
    const reason = proposalBlocked(machine);
    report(reason);
    if (reason) return;
    close();
    proposeMessage(source, machine, project, { text: firstWords });
    focusComposer(newSessionKey, "end");
  }
  return (
    <Dialog
      open
      title="Create with agent"
      description="Say in a new session what should happen and when. The agent makes the automation."
      finalFocus={focus}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!project || unavailable} onClick={open}>
            Open new session
          </Button>
        </>
      }
    >
      {project ? (
        <Select
          aria-label="Project"
          items={projects.map((p) => ({ value: p.id, label: p.name }))}
          value={project}
          onValueChange={choose}
        />
      ) : (
        <p>Add a project first.</p>
      )}
      {without.length > 0 && (
        <p className="text-small text-muted">
          {names.format(without.map((agent) => agent.name))} cannot make automations.
        </p>
      )}
      {replacesMessage(source, machine) && (
        <p className="text-small text-muted">
          This replaces the message you were writing in New session.
        </p>
      )}
      {unavailable && <p role="status">Automations are unavailable.</p>}
      {problem && <p role="alert">{problem}</p>}
    </Dialog>
  );
}
