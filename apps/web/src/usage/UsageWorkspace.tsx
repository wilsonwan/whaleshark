import { ConnectionIcon } from "../machines/ConnectionIcon";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { savedSettings } from "@whaleshark/protocol";
import { CircleDollarSign, RotateCw } from "lucide-react";
import { useSavedSetting } from "../saved-settings";
import {
  useConnection,
  useFromSource,
  useMachineRows,
  useSource,
  type MachineSettings,
  type SourceState,
} from "../sessions";
import { useMachineName } from "../machines/name";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/SearchSelect";
import { SegmentedControl } from "../ui/SegmentedControl";
import { waitingAgents, type ChoiceComputer } from "./choice";
import { Counted } from "./Counted";
import { providers } from "./dashboard";
import { useAgentNames } from "./looks";
import { PriceEditor, EditPrice, type SelectedModel } from "./PriceDialog";
import { periods } from "./read-ahead";
import { machineSettings, type Directory } from "./usage";
import {
  machineOf,
  sameComputer,
  singleId,
  usageMemory,
  type Choices,
  type Machine,
} from "./usage-memory";
import { UsagePanel } from "./UsagePanel";
import { UsageQuestion } from "./UsageQuestion";
import { keptSources, useUsageSources } from "./sources";
import type { Query } from "./report";
import { listNames } from "../settings";

const metrics = savedSettings["usage.figures"].values.map((value) => ({ value, label: value }));
type Days = (typeof periods)[number]["value"];

function Figures() {
  const [metric, setMetric] = useSavedSetting("usage.figures");
  return (
    <SegmentedControl
      aria-label="Usage figures"
      options={metrics}
      value={metric}
      onValueChange={setMetric}
    />
  );
}

function PeriodPicker({ days, choose }: { days: Days; choose: (days: Days) => void }) {
  const [metric] = useSavedSetting("usage.figures");
  const picker = useMemo(
    () => (
      <SegmentedControl
        aria-label="Usage period"
        options={periods}
        value={days}
        onValueChange={choose}
      />
    ),
    [days, choose],
  );
  return metric === "Limits" ? null : picker;
}

function sameMachines(before: Machine[], now: Machine[]) {
  return (
    before.length === now.length &&
    before.every((old, i) => old.name === now[i]!.name && sameComputer(old, now[i]))
  );
}

function otherAgents(state: SourceState | undefined) {
  const names = new Map<string, string>();
  for (const { agent, agentName } of state?.sessions ?? [])
    if (!providers.has(agent) && !names.has(agent)) names.set(agent, agentName);
  return [...names];
}

function Away({ names }: { names: readonly string[] }) {
  if (names.length === 0) return null;
  return (
    <p className="text-small text-muted wrap-anywhere">
      {`Without ${listNames(names)}, which ${names.length === 1 ? "is" : "are"} not connected.`}
    </p>
  );
}

/** Longer than this the page does not wait to know whether there is something to ask. */
const patienceMs = 500;

/** Asks one computer what could be read, for as long as the page shows it. */
function AskSources({
  machine,
  settings,
  refresh,
  onAnswer,
}: {
  machine: Machine;
  settings: MachineSettings;
  refresh: number;
  onAnswer: () => void;
}) {
  const answer = useUsageSources(machine.source, machine.connection, settings, refresh);
  useEffect(onAnswer, [answer, onAnswer]);
  return null;
}

/**
  The computers on the page that ask before they read, with what they could read. An answer given
  here counts from the moment that the computer took it.
*/
function useChoices(active: readonly Machine[], state: Directory) {
  const memory = usageMemory(useSource());
  const [, answered] = useState(0);
  const [given, setGiven] = useState<Choices>(new Map());
  const local = (machine: Machine, choices: Choices) => {
    const saved = choices.get(machine.id);
    return saved && sameComputer(machine, saved.machine) ? saved.answers : undefined;
  };
  const asked = active.flatMap((machine) => {
    const settings = machineSettings(state, machine.id);
    return settings?.usageSources ? [{ machine, settings }] : [];
  });
  const computers: ChoiceComputer[] = asked.map(({ machine, settings }) => ({
    id: machine.id,
    name: machine.name,
    source: machine.source,
    sources: keptSources(machine.source, machine.connection)?.sources ?? [],
    answers: { ...local(machine, given), ...settings.usageSources },
  }));
  const key = JSON.stringify(active.map(({ id, connection }) => [id, connection]));
  const [impatient, setImpatient] = useState("");
  const isWaiting = asked.some(({ machine }) => !keptSources(machine.source, machine.connection));
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(() => setImpatient(key), patienceMs);
    return () => clearTimeout(timer);
  }, [isWaiting, key]);
  return {
    asked,
    answers: given,
    asking: waitingAgents(computers).length > 0,
    computers,
    held: isWaiting && impatient !== key,
    waiting: isWaiting,
    onAnswer: useCallback(() => answered((n) => n + 1), []),
    give: (id: string, answers: Readonly<Record<string, boolean>>) => {
      const machine = active.find((m) => m.id === id);
      if (!machine || !memory.current(machine)) return;
      memory.forget(id);
      setGiven((before) =>
        new Map(before).set(id, { machine, answers: { ...local(machine, before), ...answers } }),
      );
    },
  };
}

export const UsageWorkspace = memo(function UsageWorkspace() {
  const source = useSource(),
    machines = useMachineRows(),
    settings = useFromSource((state) => state?.settings ?? null),
    filter = useFromSource((state) => state?.filter),
    connection = useConnection(),
    name = useMachineName();
  const [days, setDays] = useState<Days>("7"),
    [machine, choose] = useState(""),
    [agent, chooseAgent] = useState(""),
    [by, group] = useState<Query["by"]>("model"),
    [pricing, setPricing] = useState(false),
    [refresh, reload] = useState(0);
  const [selectedModel, selectModel] = useState<SelectedModel>();
  const editPrice = useCallback((selected: SelectedModel) => {
    selectModel(selected);
    setPricing(true);
  }, []);
  const single = singleId(connection);
  const shown =
    filter === undefined && single
      ? [{ id: single, name: name ?? single }]
      : machines.filter((row) => row.active);
  if (machine && !shown.some((row) => row.id === machine)) choose("");
  const selected = shown.filter(({ id }) => !machine || id === machine);
  const ids = selected.map((row) => row.id);
  const active = useFromSource(
    () => selected.flatMap(({ id, name }) => machineOf(source, id, name) ?? []),
    sameMachines,
  );
  const away = selected
    .filter(({ id }) => !active.some((row) => row.id === id))
    .map((row) => row.name);
  const nameOf = useAgentNames();
  const extra = useFromSource(
    otherAgents,
    (before, now) =>
      before.length === now.length &&
      before.every(([agent, label], i) => agent === now[i]![0] && label === now[i]![1]),
  );
  const options = [
    ...[...providers.keys()].map((value) => ({ value, label: nameOf(value) })),
    ...extra.map(([value, label]) => ({ value, label: label || nameOf(value) })),
  ];
  const agentLabel = options.find(({ value }) => value === agent)?.label ?? agent;
  const { asked, asking, computers, answers, held, waiting, onAnswer, give } = useChoices(active, {
    machines,
    settings,
    filter,
  });
  const figures = useRef<HTMLDivElement>(null);
  const [, setMetric] = useSavedSetting("usage.figures");
  return (
    <div
      className="@container min-h-0 flex-1 overflow-auto"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          event.nativeEvent.isComposing ||
          !(event.target instanceof HTMLElement) ||
          !event.currentTarget.contains(event.target) ||
          event.target.closest(
            'input, textarea, select, [contenteditable], [role="textbox"], [role="combobox"], [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [aria-expanded="true"]',
          )
        )
          return;
        const metric = metrics.find(
          (option) => option.label.toLowerCase()[0] === event.key.toLowerCase(),
        );
        if (metric) {
          event.preventDefault();
          if (metric.value === "Limits")
            figures.current?.querySelectorAll("button")[metrics.indexOf(metric)]?.focus();
          setMetric(metric.value);
        }
      }}
    >
      <div className="mx-auto flex w-full max-w-372 flex-col gap-6 px-4 pt-3 pb-12 @xl:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div ref={figures} className="contents">
            <Figures />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <PeriodPicker days={days} choose={setDays} />
            {filter !== undefined && (
              <div className="max-w-48 min-w-0">
                <Select
                  aria-label="Usage connection"
                  items={[
                    { value: "", label: "All connections" },
                    ...machines.map((row) => ({
                      value: row.id,
                      label: row.name,
                      icon: <ConnectionIcon machine={row.id} />,
                      disabled: !row.active,
                    })),
                  ]}
                  value={machine}
                  onValueChange={choose}
                />
              </div>
            )}
            <div className="max-w-48 min-w-0">
              <Select
                aria-label="Usage agent"
                items={[
                  { value: "", label: "All agents" },
                  ...options.sort((a, b) => a.label.localeCompare(b.label)),
                ]}
                value={agent}
                onValueChange={chooseAgent}
              />
            </div>
            <Dialog
              size="large"
              title="Price overrides"
              open={pricing}
              onOpenChange={(open) => {
                if (!open) selectModel(undefined);
                setPricing(open);
              }}
              trigger={<IconButton label="Price overrides" icon={<CircleDollarSign />} />}
            >
              <PriceEditor machines={active} selected={selectedModel} />
            </Dialog>
            <IconButton
              label="Refresh usage"
              icon={<RotateCw />}
              onClick={() => reload((r) => r + 1)}
            />
          </div>
        </div>
        <Away names={away} />
        {asked.map(({ machine, settings }) => (
          <AskSources
            key={machine.id}
            machine={machine}
            settings={settings}
            refresh={refresh}
            onAnswer={onAnswer}
          />
        ))}
        <UsageQuestion
          computers={computers}
          shown={ids}
          onAnswer={give}
          onLeave={() =>
            figures.current
              ?.querySelector<HTMLElement>("[data-pressed]")
              ?.focus({ preventScroll: true })
          }
        />
        <EditPrice.Provider value={editPrice}>
          <UsagePanel
            key={machine}
            selected={ids.length}
            idle={!pricing && !asking && !waiting}
            machines={active}
            days={Number(days)}
            agent={agent}
            refresh={refresh}
            by={by}
            group={group}
            answers={answers}
            held={held}
            asking={asking}
          />
        </EditPrice.Provider>
        {!asking && !held && (
          <Counted
            computers={computers}
            filter={agent ? { agent, name: agentLabel } : undefined}
            several={shown.length > 1}
          />
        )}
      </div>
    </div>
  );
});
