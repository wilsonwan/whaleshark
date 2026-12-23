import { methods } from "@whaleshark/protocol";
import { ListFilter } from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Popover } from "../ui/Popover";
import { Select } from "../ui/SearchSelect";
import { activeFilters } from "./active-filters";
import { ShowSelect } from "./ListParts";
import { useForge, useRead } from "./reads";
import type { Fields, Tab } from "./navigation";
import type { Reply } from "./source";

export function filterFor(tab: Tab, fields: Fields) {
  const values = Object.fromEntries(
    Object.entries(fields).filter(([key, v]) => v && !key.startsWith("label")),
  );
  if (values.pullRequest && !/^[0-9]+$/.test(values.pullRequest)) return;
  const labels = Array.from({ length: 5 }, (_, i) => fields["label" + i]).filter(
    (v): v is string => !!v,
  );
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
  children,
}: {
  tab: Tab;
  fields: Fields;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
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
      <div className="grid w-full grid-cols-2 gap-2">{children}</div>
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

/** The filters that apply to the lists of all projects. */
export function SharedFilters(props: {
  tab: Tab;
  fields: Fields;
  change: (fields: Fields) => void;
}) {
  const [open, setOpen] = useState(false);
  if (props.tab === "runs")
    return (
      <IconButton
        label="Filters"
        tooltip="Choose a project to filter its runs"
        icon={<ListFilter />}
        disabled
        focusableWhenDisabled
      />
    );
  return (
    <FilterPopover tab={props.tab} fields={props.fields} open={open} onOpenChange={setOpen}>
      <ShowField {...props} />
      <p className="col-span-2 text-small text-muted">Choose a project for more filters.</p>
    </FilterPopover>
  );
}

export function Filters({ fields, change }: { fields: Fields; change: (fields: Fields) => void }) {
  const [open, setOpen] = useState(false);
  const { view, forge } = useForge();
  const [choices, setChoices] = useState<Reply<"choices">>();
  const load = useRead();
  const pulls = view.tab === "pullRequests";
  const runs = view.tab === "runs";
  function field(key: string, label: string, options?: string[], suggestions?: string[]) {
    const value = fields[key] ?? "";
    function set(next: string) {
      change({ ...fields, [key]: next });
    }
    return (
      <div key={key} className="flex min-w-0 flex-col gap-1 text-small">
        {label}
        {options ? (
          <Select
            aria-label={label}
            value={value}
            items={options.map((v) => ({ value: v, label: v || "Any" }))}
            onValueChange={set}
          />
        ) : (
          <>
            <Input aria-label={label} value={value} onChange={(e) => set(e.currentTarget.value)} />
            {suggestions?.length ? (
              <Select
                aria-label={"Suggested " + label}
                placeholder="Choose…"
                value={null}
                items={[...new Set(suggestions)].map((v) => ({
                  value: v,
                  label: v === "@me" ? "Me" : v,
                }))}
                onValueChange={set}
              />
            ) : null}
          </>
        )}
      </div>
    );
  }
  const people = ["@me", ...(choices?.assignable.items.map((p) => p.login) ?? [])];
  const wanted = open && !runs && !choices;
  const readChoices = useEffectEvent(() => {
    if (!load.pending()) load.read(() => forge.choices({}), setChoices);
  });
  useEffect(() => {
    if (wanted) readChoices();
  }, [wanted]);
  return (
    <FilterPopover tab={view.tab} fields={fields} open={open} onOpenChange={setOpen}>
      {!runs && <ShowField tab={view.tab} fields={fields} change={change} />}
      {runs ? (
        <>
          {field("branch", "Branch")}
          {field("event", "Event")}
          {field("actor", "Actor")}
          {field("pullRequest", "Pull request number")}
          {field("status", "Status", ["", "queued", "running", "completed", "failed", "passed"])}
        </>
      ) : (
        <>
          {load.status && <div className="col-span-2">{load.status}</div>}
          {choices &&
            Object.entries(choices).map(([key, list]) =>
              list.more ? (
                <p key={key} className="col-span-2 text-small text-muted">
                  More {key === "assignable" ? "people" : key} are available.
                </p>
              ) : null,
            )}
          {field("state", "State", ["open", "closed", "all", ...(pulls ? ["merged"] : [])])}
          {field("sort", "Sort", ["updated", "created", "comments"])}
          {field("author", "Author", undefined, people)}
          {field("assignee", "Assignee", undefined, [...people, "none"])}
          {field("milestone", "Milestone", undefined, [
            ...(pulls ? [] : ["none"]),
            ...(choices?.milestones.items.map((m) => m.title) ?? []),
          ])}
          {Array.from({ length: 5 }, (_, i) =>
            field(
              "label" + i,
              "Label " + (i + 1),
              undefined,
              choices?.labels.items.map((l) => l.name),
            ),
          )}
          {pulls && (
            <>
              {field("review", "Review", [
                "",
                "required",
                "approved",
                "changes-requested",
                "requested-from-me",
              ])}
              {field("checks", "Checks", ["", "passed", "failed", "pending"])}
              {field("draft", "Draft", ["", "yes", "no"])}
            </>
          )}
        </>
      )}
    </FilterPopover>
  );
}
