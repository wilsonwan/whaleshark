import { gitTextRulesFeature, type ProjectGitText } from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { changeable, offers, useComputers } from "../projects";
import {
  type JoinedProject,
  type Project,
  SourceProvider,
  useSource,
  useSourceState,
} from "../sessions";
import {
  gitTextRulesError,
  gitTextRulesExample,
  gitTextRulesLook,
  gitTextStyleItems,
  gitTextStyleLine,
  gitTextStyleName,
  SettingsGroup,
  SettingsRow,
} from "../settings";
import { Select } from "../ui/Select";
import { useSelectAction } from "../ui/useSelectAction";
import { useBases } from "../worktrees";

function useGitTextTargets(entry: JoinedProject) {
  const root = useSource();
  const machines = useSourceState()?.machines;
  return changeable(root, machines, entry).filter(({ source }) =>
    offers(source.getConnection(), gitTextRulesFeature),
  );
}

/** Changes how texts are written on each connected computer that can, and says who refused. */
function useChooseGitText(entry: JoinedProject) {
  const targets = useGitTextTargets(entry);
  const computers = useComputers();
  return async (gitText: ProjectGitText): Promise<string | null> => {
    if (!targets.length) return "None of its computers is connected.";
    const refusals = await Promise.all(
      targets.map(async ({ project, source }) => {
        const outcome = await source.setProjectChoices(project.id, { gitText });
        if (outcome.ok) return [];
        const name = computers.find(({ id }) => id === project.machine)?.name;
        return [
          name ? `${name} did not change: ${outcome.failure.message}` : outcome.failure.message,
        ];
      }),
    );
    return refusals.flat().join("\n") || null;
  };
}

export function GitTextRows({ entry }: { entry: JoinedProject }) {
  const [first] = useGitTextTargets(entry);
  return first ? (
    <SourceProvider source={first.source}>
      <InRepository entry={entry} project={first.project} />
    </SourceProvider>
  ) : null;
}

/** Whether the folder is in Git. A lost connection keeps the last answer. */
function useInGit(project: Project) {
  const { bases, failure } = useBases(project.id, "settings");
  const [last, setLast] = useState(false);
  const inGit = !!bases || (last && failure?.code !== "not_a_repository");
  if (inGit !== last) setLast(inGit);
  return inGit;
}

function InRepository({ entry, project }: { entry: JoinedProject; project: Project }) {
  return useInGit(project) ? <Rows entry={entry} project={project} /> : null;
}

/** `saved` is what was kept when the text was typed. Once the text is sent, a newer one counts. */
interface Draft {
  text: string;
  saved: string;
  sent: boolean;
}

function Rows({ entry, project }: { entry: JoinedProject; project: Project }) {
  const computer = useSourceState()?.settings;
  const choose = useChooseGitText(entry);
  const { busy, wrapper, run } = useSelectAction();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const focusField = useRef(false);
  const { style, rules: saved } = project.gitText ?? { style: "inherit" as const, rules: "" };
  const rules = draft && !(draft.sent && draft.saved !== saved) ? draft.text : saved;
  const usual = computer?.gitTextStyle ?? "repository";
  useEffect(() => {
    if (busy || !focusField.current || !field.current) return;
    focusField.current = false;
    field.current.focus();
  }, [busy, style]);
  const send = async (next: ProjectGitText) => {
    setFailure(null);
    const refusal = await run(() => choose(next));
    setFailure(refusal);
    return refusal === null;
  };
  const commit = async () => {
    if (rules === saved && !error) return setDraft(null);
    const problem = gitTextRulesError(rules);
    setError(problem);
    if (problem) return;
    const sent = { text: rules, saved, sent: true };
    if (await send({ style, rules }))
      setDraft((current) => (current?.text === rules ? sent : current));
  };
  return (
    <SettingsGroup title="Commits and PRs">
      <SettingsRow
        name="Style"
        description={
          <span className="whitespace-normal">
            {style === "inherit"
              ? gitTextStyleLine(usual, computer?.gitTextRules ?? "")
              : gitTextStyleLine(style, rules)}
          </span>
        }
        failure={failure}
        control={(id) => (
          <div ref={wrapper} className="@container w-72 max-w-full shrink-0">
            <Select
              aria-labelledby={id}
              aria-busy={busy || undefined}
              items={[
                {
                  value: "inherit" as const,
                  label: `As set for this computer (${gitTextStyleName(usual)})`,
                },
                ...gitTextStyleItems,
              ]}
              value={style}
              disabled={busy}
              onValueChange={(next) => {
                const kept = gitTextRulesError(rules) ? saved : rules;
                focusField.current = next === "custom" && kept.trim() === "";
                void send({ style: next, rules: kept }).then((taken) => {
                  if (!taken) focusField.current = false;
                });
              }}
            />
          </div>
        )}
      />
      {style === "custom" && (
        <SettingsRow
          name="Your rules"
          description={
            <span className="whitespace-normal">
              For this folder, in place of those of the computer
            </span>
          }
          failure={error}
          control={() => null}
          below={(id) => (
            <textarea
              ref={field}
              aria-labelledby={id}
              rows={4}
              className={gitTextRulesLook}
              readOnly={busy}
              placeholder={gitTextRulesExample}
              value={rules}
              onChange={(event) => {
                setError(null);
                setDraft({ text: event.currentTarget.value, saved, sent: false });
              }}
              onBlur={() => void commit()}
            />
          )}
        />
      )}
    </SettingsGroup>
  );
}
