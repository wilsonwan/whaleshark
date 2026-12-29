import { useId, useLayoutEffect, useRef, useState } from "react";
import { AgentMark } from "../agent-line";
import { plainText } from "../git";
import { listNames } from "../settings";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { answersFor, sourceWords, waitingAgents, type ChoiceComputer, type Listed } from "./choice";

type Answers = Readonly<Record<string, boolean>>;

/**
  Asks which agents Usage may read, for as long as one of them was not answered. A computer that did
  not take the answer stays in the question also while it is away.
*/
export function UsageQuestion({
  computers,
  shown,
  onAnswer,
  onLeave,
}: {
  computers: readonly ChoiceComputer[];
  /** The ids of all computers on the page, also those that cannot ask or are away. */
  shown: readonly string[];
  onAnswer: (computer: string, answers: Answers) => void;
  /** Runs when the question goes while the focus is in it. */
  onLeave: () => void;
}) {
  const [sent, setSent] = useState<readonly ChoiceComputer[]>([]);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const [said, say] = useState("");
  const away = sent.filter(
    ({ id }) => shown.includes(id) && !computers.some((computer) => computer.id === id),
  );
  const asked = [...computers, ...away];
  const rows = waitingAgents(asked);
  const failed = asked.filter(
    ({ id }) =>
      failures.has(id) && rows.some((row) => row.computers.some((computer) => computer.id === id)),
  );

  async function save(answerOf: (agent: string) => boolean) {
    const targets = asked.filter(({ id }) =>
      rows.some((row) => row.computers.some((computer) => computer.id === id)),
    );
    setSent(targets);
    setFailures(new Map());
    say("");
    const refused = new Map<string, string>();
    await Promise.all(
      targets.map(async (computer) => {
        const { id, name, source, answers } = computer;
        const given = Object.fromEntries(
          rows
            .filter((row) => row.computers.includes(computer))
            .map(({ agent }) => [agent, answerOf(agent)]),
        );
        const outcome = await source.updateSettings(answersFor(answers, given));
        if (outcome.ok) onAnswer(id, given);
        else refused.set(id, `${name} · ${plainText(outcome.failure.message)}`);
      }),
    );
    setSent(targets.filter(({ id }) => refused.has(id)));
    setFailures(refused);
    if (refused.size === 0) say("Your choice was saved.");
  }

  return (
    <>
      <p role="status" className="sr-only">
        {said}
      </p>
      {rows.length > 0 && (
        <Question
          rows={rows}
          of={shown.length}
          failures={failed.map(({ id }) => failures.get(id)!)}
          save={save}
          onLeave={onLeave}
        />
      )}
    </>
  );
}

function Question({
  rows,
  of,
  failures,
  save,
  onLeave,
}: {
  rows: readonly Listed[];
  /** How many computers the page shows. */
  of: number;
  failures: readonly string[];
  save: (answerOf: (agent: string) => boolean) => Promise<void>;
  onLeave: () => void;
}) {
  const id = useId();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const region = useRef<HTMLElement>(null);
  const hasFocus = useRef(false);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useLayoutEffect(
    () => () => {
      const { activeElement, body } = document;
      if (hasFocus.current && (activeElement === body || region.current?.contains(activeElement)))
        leave.current();
    },
    [],
  );
  async function answer(answerOf: (agent: string) => boolean) {
    const pressed = document.activeElement;
    setSaving(true);
    await save(answerOf);
    setSaving(false);
    // A button that is off loses the focus, so one that is on again takes it back.
    requestAnimationFrame(() => {
      if (hasFocus.current && document.activeElement === document.body)
        (pressed as HTMLElement | null)?.focus({ preventScroll: true });
    });
  }
  return (
    <section
      ref={region}
      aria-labelledby={id}
      onFocus={() => (hasFocus.current = true)}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (relatedTarget && !currentTarget.contains(relatedTarget)) hasFocus.current = false;
      }}
      className="mx-auto flex w-full max-w-lg flex-col gap-4 rounded-card bg-fill p-5"
    >
      <div className="flex flex-col gap-1.5 text-center">
        <h2 id={id} className="text-title font-semibold">
          Which agents may Usage read?
        </h2>
        <p className="text-ui text-balance text-muted">
          Your sessions in Whaleshark always count. Choose the agents that Whaleshark may also read
          for work outside it and for the limits of your plan. You can change this later.
        </p>
      </div>
      <ul className="flex flex-col divide-y divide-line">
        {rows.map((row) => (
          <AgentRow
            key={row.agent}
            row={row}
            of={of}
            on={!off.has(row.agent)}
            disabled={saving}
            onChange={(on) =>
              setOff((before) => {
                const next = new Set(before);
                if (on) next.delete(row.agent);
                else next.add(row.agent);
                return next;
              })
            }
          />
        ))}
      </ul>
      {failures.length > 0 && (
        <div role="alert" className="flex flex-col gap-1 text-small text-error wrap-anywhere">
          {failures.map((failure) => (
            <p key={failure}>{failure}</p>
          ))}
        </div>
      )}
      <div className="flex justify-end gap-2 @max-lg:*:flex-1">
        <Button disabled={saving} onClick={() => void answer(() => false)}>
          Don’t allow
        </Button>
        <Button
          variant="primary"
          disabled={saving}
          onClick={() => void answer((agent) => !off.has(agent))}
        >
          Allow
        </Button>
      </div>
    </section>
  );
}

function AgentRow({
  row,
  of,
  on,
  disabled,
  onChange,
}: {
  row: Listed;
  of: number;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  const { agent, name, computers } = row;
  const where = computers.length < of ? ` · ${listNames(computers.map((c) => c.name))}` : "";
  return (
    <li className="flex min-h-14 items-center gap-3 py-2">
      <AgentMark agent={agent} size="size-5" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span id={id} className="text-ui wrap-anywhere">
          {name}
        </span>
        <span id={id + "-what"} className="text-small text-muted wrap-anywhere">
          {sourceWords(row)}
          {where}
        </span>
      </div>
      <Switch
        aria-labelledby={id}
        aria-describedby={id + "-what"}
        checked={on}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </li>
  );
}
