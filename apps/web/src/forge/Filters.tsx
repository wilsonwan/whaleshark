import { keptFiltersFeature, methods } from "@whaleshark/protocol";
import { ListFilter } from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { hasFeature, useConnection, useSource, type Project } from "../sessions";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Popover } from "../ui/Popover";
import { Select } from "../ui/SearchSelect";
import { SuggestField, SuggestList } from "../ui/SuggestField";
import { activeFilters, choiceLabel, keywords } from "./active-filters";
import { KeptFilters } from "./KeptFilters";
import { ShowSelect } from "./ListParts";
import { useForge, useRead } from "./reads";
import type { Fields, Tab } from "./navigation";
import type { Reply } from "./source";

const maxLabels = 5;
const labelKeys = Array.from({ length: maxLabels }, (_, i) => "label" + i);
const labelsOf = (fields: Fields) =>
  labelKeys.map((key) => fields[key]).filter((v): v is string => !!v);
const withLabels = (fields: Fields, labels: string[]): Fields => ({
  ...fields,
  ...Object.fromEntries(labelKeys.map((key, i) => [key, labels[i] ?? ""])),
});
const keywordFor = (said: string) => Object.keys(keywords).find((key) => keywords[key] === said);

export function filterFor(tab: Tab, fields: Fields) {
  const values = Object.fromEntries(
    Object.entries(fields).filter(([key, v]) => v && !key.startsWith("label")),
  );
  if (values.pullRequest && !/^[0-9]+$/.test(values.pullRequest)) return;
  const labels = labelsOf(fields);
  const filter = {
    ...values,
    ...(values.pullRequest && { pullRequest: Number(values.pullRequest) }),
    ...(values.draft && { draft: values.draft === "yes" }),
    ...(labels.length && { labels }),
  };
  if (tab === "issues") {
    const parsed = methods["forge.issues"].params.shape.filter.safeParse(filter);
    return parsed.success ? ({ tab, value: parsed.data } as const) : undefined;
  }
  if (tab === "runs") {
    const parsed = methods["forge.runs"].params.shape.filter.safeParse(filter);
    return parsed.success ? ({ tab, value: parsed.data } as const) : undefined;
  }
  const parsed = methods["forge.pullRequests"].params.shape.filter.safeParse(filter);
  return parsed.success ? ({ tab, value: parsed.data } as const) : undefined;
}

function FilterPopover({
  tab,
  fields,
  open,
  onOpenChange,
  change,
  canKeep,
  children,
}: {
  tab: Tab;
  fields: Fields;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  change: (fields: Fields) => void;
  canKeep: boolean;
  children: ReactNode;
}) {
  const parsed = open && canKeep && tab !== "runs" ? filterFor(tab, fields) : undefined;
  const on = activeFilters(tab, fields).length;
  return (
    <Popover
      label="Filters"
      side="bottom"
      size="large"
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <IconButton
          label="Filters"
          aria-description={on ? `${on} on` : undefined}
          icon={<ListFilter />}
          className={on ? "bg-accent-soft text-primary" : undefined}
        />
      }
    >
      <div className="grid w-full grid-cols-2 gap-2">
        {tab !== "runs" && canKeep && (
          <KeptFilters
            tab={tab}
            current={parsed?.tab === "runs" ? undefined : parsed?.value}
            apply={(next) => {
              change(next);
              onOpenChange(false);
            }}
          />
        )}
        {children}
      </div>
    </Popover>
  );
}

function ShowField(props: { tab: Tab; fields: Fields; change: (fields: Fields) => void }) {
  return (
    <div className="col-span-2 flex min-w-0 flex-col gap-1 text-small">
      Show
      <ShowSelect {...props} />
    </div>
  );
}

function Unreadable({ count }: { count: number }) {
  return count > 0 && <p className="col-span-2 text-small text-muted">{count} unreadable</p>;
}

/** The filters that apply to the lists of all projects. */
export function SharedFilters({
  projects,
  unreadable,
  ...props
}: {
  projects: Project[];
  unreadable: number;
  tab: Tab;
  fields: Fields;
  change: (fields: Fields) => void;
}) {
  const [open, setOpen] = useState(false);
  const source = useSource();
  if (props.tab === "runs" && !unreadable)
    return (
      <IconButton
        label="Filters"
        tooltip="Choose a folder to filter its runs"
        icon={<ListFilter />}
        disabled
        focusableWhenDisabled
      />
    );
  return (
    <FilterPopover
      canKeep={projects.some(({ machine }) =>
        hasFeature((source.forMachine?.(machine) ?? source).getConnection(), keptFiltersFeature),
      )}
      change={props.change}
      tab={props.tab}
      fields={props.fields}
      open={open}
      onOpenChange={setOpen}
    >
      <Unreadable count={unreadable} />
      {props.tab !== "runs" && <ShowField {...props} />}
      <p className="col-span-2 text-small text-muted">Choose a folder for more filters.</p>
    </FilterPopover>
  );
}

export function Filters({
  fields,
  change,
  unreadable,
}: {
  unreadable: number;
  fields: Fields;
  change: (fields: Fields) => void;
}) {
  const [open, setOpen] = useState(false);
  const { view, forge } = useForge();
  const canKeep = hasFeature(useConnection(), keptFiltersFeature);
  const [choices, setChoices] = useState<Reply<"choices">>();
  const load = useRead();
  const pulls = view.tab === "pullRequests";
  const runs = view.tab === "runs";
  const set = (key: string) => (next: string) => change({ ...fields, [key]: next });
  const titled = (key: string, label: string, control: ReactNode) => (
    <div key={key} className="flex min-w-0 flex-col gap-1 text-small">
      {label}
      {control}
    </div>
  );
  const choice = (key: string, label: string, options: string[]) =>
    titled(
      key,
      label,
      <Select
        aria-label={label}
        value={fields[key] ?? ""}
        items={options.map((v) => ({ value: v, label: v ? choiceLabel(v) : "Any" }))}
        onValueChange={set(key)}
      />,
    );
  const written = (key: string, label: string) =>
    titled(
      key,
      label,
      <Input
        aria-label={label}
        value={fields[key] ?? ""}
        onChange={(e) => set(key)(e.currentTarget.value)}
      />,
    );
  const suggested = (key: string, label: string, suggestions: string[]) => {
    const value = fields[key] ?? "";
    return titled(
      key,
      label,
      <SuggestField
        aria-label={label}
        placeholder="Any"
        value={keywords[value] ?? value}
        suggestions={[...new Set(suggestions)].map((v) => keywords[v] ?? v)}
        onValueChange={(next) => set(key)(keywordFor(next) ?? next)}
      />,
    );
  };
  const people = ["@me", ...(choices?.assignable.items.map((p) => p.login) ?? [])];
  const wanted = open && !runs && !choices;
  const readChoices = useEffectEvent(() => {
    if (!load.pending()) load.read(() => forge.choices({}), setChoices);
  });
  useEffect(() => {
    if (wanted) readChoices();
  }, [wanted]);
  return (
    <FilterPopover
      canKeep={canKeep}
      change={change}
      tab={view.tab}
      fields={fields}
      open={open}
      onOpenChange={setOpen}
    >
      <Unreadable count={unreadable} />
      {!runs && <ShowField tab={view.tab} fields={fields} change={change} />}
      {runs ? (
        <>
          {written("branch", "Branch")}
          {written("event", "Event")}
          {written("actor", "Actor")}
          {written("pullRequest", "Pull request number")}
          {choice("status", "Status", ["", "queued", "running", "completed", "failed", "passed"])}
        </>
      ) : (
        <>
          {load.status && <div className="col-span-2">{load.status}</div>}
          {choices &&
            (["labels", "milestones", "assignable"] as const).map((key) =>
              choices[key].more ? (
                <p key={key} className="col-span-2 text-small text-muted">
                  More {key === "assignable" ? "people" : key} are available.
                </p>
              ) : null,
            )}
          {choice("state", "State", ["open", "closed", "all", ...(pulls ? ["merged"] : [])])}
          {choice("sort", "Sort", ["updated", "created", "comments"])}
          {suggested("author", "Author", people)}
          {suggested("assignee", "Assignee", [...people, "none"])}
          <div className="col-span-2">
            {suggested("milestone", "Milestone", [
              ...(pulls ? [] : ["none"]),
              ...(choices?.milestones.items.map((m) => m.title) ?? []),
            ])}
          </div>
          <div className="col-span-2 flex min-w-0 flex-col gap-1 text-small">
            Labels
            <SuggestList
              aria-label="Labels"
              placeholder="Any"
              max={maxLabels}
              values={labelsOf(fields)}
              suggestions={[...new Set(choices?.labels.items.map((l) => l.name))]}
              onValuesChange={(labels) => change(withLabels(fields, labels))}
            />
          </div>
          {pulls && (
            <>
              {choice("review", "Review", [
                "",
                "required",
                "approved",
                "changes-requested",
                "requested-from-me",
              ])}
              {choice("checks", "Checks", ["", "passed", "failed", "pending"])}
              {choice("draft", "Draft", ["", "yes", "no"])}
            </>
          )}
        </>
      )}
    </FilterPopover>
  );
}
