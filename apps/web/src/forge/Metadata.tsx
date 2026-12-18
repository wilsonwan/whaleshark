import { useEffectEvent, useLayoutEffect, useState } from "react";
import { failed, type Outcome } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { Marks, type FieldProps } from "./FieldText";
import { repositoryKey } from "./navigation";
import { useRead } from "./reads";
import type { Reply } from "./source";

type Choices = Reply<"choices">;

function Names({
  field,
  draft,
  change,
  issue,
  login,
  choices,
}: FieldProps & {
  field: "labels" | "assignees";
  choices?: Choices;
}) {
  const labels = field === "labels";
  const input = labels ? "label" : "assignee";
  const partial = labels ? issue?.labelsMore : issue?.assigneesMore;
  const values = draft[field];
  const query = draft[input];
  const items = labels
    ? choices?.labels.items.map((l) => l.name)
    : choices?.assignable.items.map((p) => p.login);
  const more = labels ? choices?.labels.more : choices?.assignable.more;
  const contains = (name: string) =>
    values.some((value) => value.toLowerCase() === name.toLowerCase());
  function replace(next: string[]) {
    change({ ...draft, [field]: next, [input]: "", complete: false });
  }
  return (
    <fieldset className="flex flex-col items-start gap-1">
      <legend>{labels ? "Labels" : "Assignees"}</legend>
      {values.map((name, i) => (
        <Button key={i} onClick={() => replace(values.filter((_, j) => j !== i))}>
          Remove {input} <Revealed controls text={name} />
        </Button>
      ))}
      <Input
        aria-label={labels ? "Label" : "Assignee"}
        value={query}
        placeholder="Search or enter an exact value"
        onChange={(e) => change({ ...draft, [input]: e.currentTarget.value })}
      />
      <Marks value={query} />
      <Button disabled={!query || contains(query)} onClick={() => replace([...values, query])}>
        Add {input}
      </Button>
      {!labels && (
        <Button disabled={contains(login)} onClick={() => replace([...values, login])}>
          Assign yourself
        </Button>
      )}
      {items && (
        <div className="flex max-h-32 flex-wrap gap-1 overflow-auto">
          {items
            .filter((name) => name.toLowerCase().includes(query.toLowerCase()))
            .map((name, i) => (
              <Button key={i} disabled={contains(name)} onClick={() => replace([...values, name])}>
                <Revealed controls text={name} />
              </Button>
            ))}
        </div>
      )}
      {more && (
        <p>
          More {field} are available. Enter an exact {labels ? "name" : "login"}.
        </p>
      )}
      {partial && (
        <>
          <p>
            Only some {field} are shown on the issue. Applying replaces all {field}, including those
            not shown.
          </p>
          <Checkbox
            label={
              values.length ? "Replace all " + field + " with this selection" : "Clear all " + field
            }
            checked={draft.complete}
            onCheckedChange={(complete) => change({ ...draft, complete })}
          />
        </>
      )}
    </fieldset>
  );
}

export function Metadata(props: FieldProps) {
  const { issue, repository, form, draft, change } = props;
  const [choices, setChoices] = useState<Choices>();
  const [query, search] = useState("");
  const load = useRead();
  const loadChoices = useEffectEvent(() => {
    load.read(async (forge, active): Promise<Outcome<Choices>> => {
      async function verify() {
        const reply = issue
          ? await forge.issue({ number: issue.number })
          : await forge.issues({ limit: 1 });
        if (!reply.ok) return reply;
        if (
          !active() ||
          repositoryKey(reply.value.repository) !== repositoryKey(repository) ||
          ("issue" in reply.value && reply.value.issue.number !== issue?.number)
        ) {
          if (active()) props.mismatch?.();
          return failed<never>("The repository or issue changed. Load again.");
        }
      }
      const before = await verify();
      if (before) return before;
      const result = await forge.choices({});
      if (!result.ok || !active()) return result;
      return (await verify()) ?? result;
    }, setChoices);
  });
  useLayoutEffect(() => {
    loadChoices();
  }, []);
  return (
    <>
      {load.status}
      {(form === "createIssue" || form === "setLabels") && (
        <Names {...props} field="labels" choices={choices} />
      )}
      {(form === "createIssue" || form === "setAssignees") && (
        <Names {...props} field="assignees" choices={choices} />
      )}
      {(form === "createIssue" || form === "setMilestone") && (
        <fieldset className="flex flex-col items-start gap-1">
          <legend>Milestone</legend>
          <Input
            aria-label="Milestone number"
            value={draft.milestone}
            placeholder="Number, or leave empty to clear"
            onChange={(e) => change({ ...draft, milestone: e.currentTarget.value })}
          />
          <Marks value={draft.milestone} />
          <Input
            aria-label="Search milestones"
            value={query}
            onChange={(e) => search(e.currentTarget.value)}
          />
          <Marks value={query} />
          <div className="flex max-h-32 flex-wrap gap-1 overflow-auto">
            {choices?.milestones.items
              .filter((m) => m.title.toLowerCase().includes(query.toLowerCase()))
              .map((m) => (
                <Button
                  key={m.number}
                  onClick={() => change({ ...draft, milestone: String(m.number) })}
                >
                  <Revealed controls text={"#" + m.number + " " + m.title} />
                </Button>
              ))}
          </div>
          {choices?.milestones.more && <p>More milestones are available. Enter an exact number.</p>}
        </fieldset>
      )}
    </>
  );
}
