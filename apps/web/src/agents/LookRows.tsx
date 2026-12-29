import {
  agentColours,
  agentNameSchema,
  maxAgentNameLength,
  type AgentDetails,
} from "@whaleshark/protocol";
import { Check, Pipette } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";
import type { Agent } from "../sessions";
import {
  listNames,
  SettingsGroup,
  SettingsRow,
  useTargetSetting,
  type Setting,
  type SettingsTarget,
} from "../settings";
import { useMarkColour } from "../theme";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";
import { withLook } from "./details";

const detailsOf = (agent: string): Setting<AgentDetails> => ({
  id: "agentDetails",
  read: ({ agentDetails }) => agentDetails,
  change: (agentDetails) => ({ agentDetails, changed: { agentDetails: [agent] } }),
  same: (a, b) => JSON.stringify(a[agent]) === JSON.stringify(b[agent]),
});

type Look = Parameters<typeof withLook>[2];

const usualNameOf = (agent: Agent) => agent.usualName ?? agent.name;

/** Why a name typed for an agent cannot be saved, or null when it can. */
function problemOf(name: string, others: readonly Agent[]) {
  if (Array.from(name).length > maxAgentNameLength)
    return `Use a name of ${maxAgentNameLength} characters at most.`;
  if (!agentNameSchema.safeParse(name).success)
    return "Use a name without line breaks, tabs and other control characters.";
  const taken = others.some((other) => other.name.toLowerCase() === name.toLowerCase());
  return taken ? "Another agent already has this name." : null;
}

/**
 * The rows that give an agent a name and a colour, which are the same on all of the person's
 * computers. Without a server that keeps them there are none.
 */
export function LookRows({
  agent,
  agents,
  targets,
}: {
  agent: Agent;
  /** The agents beside it, whose names are taken. */
  agents: readonly Agent[];
  /** The computers, also those that are away. */
  targets: readonly SettingsTarget[];
}) {
  const state = useTargetSetting(detailsOf(agent.id), targets);
  const [sending, setSending] = useState<{ look: Look; done: Promise<boolean> } | null>(null);
  const older = targets.filter(({ settings }) => settings && !settings.agentDetails);
  const keeping = state.targets[0] ?? targets.find(({ settings }) => settings?.agentDetails);
  if (!keeping) return null;
  const { name = "", colour } = keeping.settings?.agentDetails?.[agent.id] ?? {};
  const wanted = { colour, ...sending?.look };
  const disabled = state.targets.length === 0 || (state.disabled && !sending);
  function sendAfterLast(change: Look) {
    const look = { ...sending?.look, ...change };
    const send = () =>
      state.write({}, ({ settings }) => withLook(settings?.agentDetails, agent.id, look));
    const next = { look, done: sending ? sending.done.then(send) : send() };
    setSending(next);
    void next.done.finally(() => setSending((last) => (last === next ? null : last)));
    return next.done;
  }
  return (
    <SettingsGroup
      label="Name and colour"
      note={
        <div className="text-small text-muted wrap-anywhere">
          <p>The name and the colour are the same on all your computers.</p>
          {older.length > 0 && (
            <p>
              {older.length === 1
                ? `${listNames(older.map((row) => row.name))} shows the usual name until its server is updated.`
                : `${listNames(older.map((row) => row.name))} show the usual name until their servers are updated.`}
            </p>
          )}
        </div>
      }
    >
      <NameRow
        saved={name}
        usual={usualNameOf(agent)}
        others={agents.filter(({ id }) => id !== agent.id)}
        disabled={disabled}
        saving={state.saving}
        save={(next) => sendAfterLast({ name: next })}
      />
      <ColourRow
        colour={colour}
        disabled={disabled}
        save={async (next) => next === wanted.colour || sendAfterLast({ colour: next })}
      />
      {state.failure && (
        <p role="alert" className="px-3.5 text-small whitespace-pre-line text-error wrap-anywhere">
          {state.failure}
        </p>
      )}
    </SettingsGroup>
  );
}

function NameRow({
  saved,
  usual,
  others,
  disabled,
  saving,
  save,
}: {
  saved: string;
  usual: string;
  others: readonly Agent[];
  disabled: boolean;
  saving: boolean;
  save: (name: string | undefined) => Promise<boolean>;
}) {
  const [typed, type] = useState<string | null>(null);
  const [problem, refuse] = useState<string | null>(null);
  async function commit() {
    if (typed === null || saving) return;
    const trimmed = typed.trim();
    const next = trimmed === usual ? "" : trimmed;
    const found = next && next !== saved ? problemOf(next, others) : null;
    refuse(found);
    if (found) return;
    if (next !== saved) await save(next || undefined);
    type(null);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void commit();
    } else if (event.key === "Escape" && typed !== null) {
      event.preventDefault();
      type(null);
      refuse(null);
    }
  }
  return (
    <SettingsRow
      name="Name"
      failure={problem}
      control={() => (
        <Input
          className="w-56"
          aria-label={`Name for ${usual}`}
          aria-invalid={!!problem}
          aria-busy={saving}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          readOnly={saving}
          placeholder={usual}
          value={typed ?? saved}
          onChange={(event) => {
            type(event.currentTarget.value);
            refuse(null);
          }}
          onBlur={() => void commit()}
          onKeyDown={onKeyDown}
        />
      )}
    />
  );
}

const round =
  "relative grid size-7 shrink-0 place-items-center rounded-full outline-offset-2 [&_svg]:size-4";

const steps: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

function ColourRow({
  colour,
  disabled,
  save,
}: {
  colour: string | undefined;
  disabled: boolean;
  save: (colour: string | undefined) => Promise<boolean>;
}) {
  const drawn = useMarkColour();
  const swatches = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [picked, pick] = useState<string | null>(null);
  const chosen = agentColours.findIndex(({ value }) => value === colour);
  const [at, moveTo] = useState<number | null>(null);
  const reached = at ?? Math.max(0, chosen);
  const other = picked ?? (chosen < 0 ? colour : undefined);
  const finish = useEffectEvent(async (value: string) => {
    await save(value);
    pick(null);
  });
  useEffect(() => {
    const input = field.current;
    if (!input) return;
    const done = () => void finish(input.value.toLowerCase());
    input.addEventListener("change", done);
    return () => input.removeEventListener("change", done);
  }, []);
  function onKeyDown(event: KeyboardEvent) {
    const { length } = agentColours;
    const step = steps[event.key];
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? length - 1
          : step && (reached + step + length) % length;
    if (next === undefined) return;
    event.preventDefault();
    moveTo(next);
    swatches.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  }
  return (
    <SettingsRow
      name="Colour"
      control={() => (
        <Button
          size="small"
          focusableWhenDisabled
          disabled={disabled || !colour}
          onClick={() => void save(undefined)}
        >
          Usual colour
        </Button>
      )}
      below={(id) => (
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <div
            ref={swatches}
            role="radiogroup"
            aria-labelledby={id}
            className="contents"
            onKeyDown={onKeyDown}
          >
            {agentColours.map(({ name, value }, index) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-label={name}
                title={name}
                aria-checked={index === chosen}
                tabIndex={index === reached ? 0 : -1}
                disabled={disabled}
                className={cx(round, "disabled:opacity-40")}
                style={{ background: drawn(value) }}
                onFocus={() => moveTo(index)}
                onBlur={() => moveTo(null)}
                onClick={() => void save(value)}
              >
                {index === chosen && !picked && <Check aria-hidden className="text-sheet" />}
              </button>
            ))}
          </div>
          <label
            title="Other colour"
            className={cx(
              round,
              "bg-control has-focus-visible:outline-2 has-focus-visible:outline-accent has-disabled:opacity-40",
            )}
            style={{ background: other && drawn(other) }}
          >
            {other ? <Check aria-hidden className="text-sheet" /> : <Pipette aria-hidden />}
            <input
              ref={field}
              type="color"
              aria-label="Other colour"
              aria-description={other ? "Chosen" : undefined}
              disabled={disabled}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              value={picked ?? colour ?? agentColours[0].value}
              onChange={(event) => pick(event.currentTarget.value)}
            />
          </label>
        </div>
      )}
    />
  );
}
