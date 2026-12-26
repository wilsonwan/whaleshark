import { useState } from "react";
import { CircleAlert, Clock } from "lucide-react";
import type { ReportRange } from "@whaleshark/protocol";
import {
  proposalBlocked,
  proposeMessage,
  replacesMessage,
  ReplaceMessageDialog,
} from "../new-session";
import { useSource } from "../sessions";
import { listNames } from "../settings";
import { closeSettings } from "../shell";
import { Button } from "../ui/Button";
import type { Merged } from "./merge";
import { findingLine, rangeNames } from "./words";

const shownAtFirst = 6;

/** Writes the facts into the box of a new session on that computer. The person sends them. */
function useAskAgent() {
  const source = useSource();
  const [replacing, setReplacing] = useState<() => void>();
  const [problem, setProblem] = useState<string>();
  function ask(machine: string, text: string) {
    const reason = proposalBlocked(machine);
    setProblem(reason);
    if (reason) return;
    const propose = () => {
      setReplacing(undefined);
      closeSettings();
      proposeMessage(source, machine, undefined, { text });
    };
    if (replacesMessage(source, machine)) setReplacing(() => propose);
    else propose();
  }
  return {
    ask,
    notice: (
      <>
        {problem && (
          <p role="alert" className="px-3.5 text-small text-error">
            {problem}
          </p>
        )}
        {replacing && (
          <ReplaceMessageDialog onReplace={replacing} onCancel={() => setReplacing(undefined)} />
        )}
      </>
    ),
  };
}

export function Findings({
  findings,
  young,
  several,
  range,
  now,
}: Pick<Merged, "findings" | "young"> & {
  several: boolean;
  range: ReportRange;
  now: number;
}) {
  const { ask, notice } = useAskAgent();
  const [all, showAll] = useState(false);
  const shown = all ? findings : findings.slice(0, shownAtFirst);
  const tooYoung =
    young.length > 0 &&
    `There is too little to compare with yet${several ? ` on ${listNames(young)}` : ""}.`;
  return (
    <>
      {findings.length === 0 && (
        <p className="px-3.5 text-ui">
          {tooYoung
            ? `Nothing failed. ${tooYoung}`
            : `Nothing failed or was slow ${range === "update" ? "since the update" : "in the last " + rangeNames[range]}.`}
        </p>
      )}
      <ul>
        {shown.map(({ machine, name, report, finding }) => {
          const Icon = finding.kind === "failed" ? CircleAlert : Clock;
          const title = several ? `${finding.title} on ${name}` : finding.title;
          return (
            <li key={`${machine} ${finding.title}`} className="flex items-center gap-3 px-3.5 py-2">
              <Icon
                role="img"
                aria-label={finding.kind === "failed" ? "Failed" : "Slower"}
                className={`size-4 shrink-0 ${finding.kind === "failed" ? "text-error" : "text-highlight-icon"}`}
              />
              <div className="min-w-0 flex-1">
                <p className="text-ui wrap-anywhere">{title}</p>
                <p className="text-small text-muted">{findingLine(finding, range, report, now)}</p>
              </div>
              <Button
                size="small"
                className="shrink-0"
                aria-label={`Ask an agent: ${title}`}
                onClick={() => ask(machine, finding.ask)}
              >
                Ask an agent
              </Button>
            </li>
          );
        })}
      </ul>
      {findings.length > shown.length && (
        <Button size="small" className="mx-3.5 self-start" onClick={() => showAll(true)}>
          Show {findings.length - shown.length} more
        </Button>
      )}
      {findings.length > 0 && tooYoung && (
        <p className="px-3.5 pt-1 text-small text-muted">{tooYoung}</p>
      )}
      {notice}
    </>
  );
}
