import { methods } from "@whaleshark/protocol";
import { useEffect, useEffectEvent, useState } from "react";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";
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

export function Filters({
  fields,
  change,
  open,
}: {
  fields: Fields;
  change: (fields: Fields) => void;
  open: boolean;
}) {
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
    <>
      {open && (
        <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2">
          {!runs && (
            <div className="flex min-w-0 flex-col gap-1 text-small">
              Show
              <ShowSelect tab={view.tab} fields={fields} change={change} />
            </div>
          )}
          {runs ? (
            <>
              {field("branch", "Branch")}
              {field("event", "Event")}
              {field("actor", "Actor")}
              {field("pullRequest", "Pull request number")}
              {field("status", "Status", [
                "",
                "queued",
                "running",
                "completed",
                "failed",
                "passed",
              ])}
            </>
          ) : (
            <>
              {load.status}
              {choices &&
                Object.entries(choices).map(([key, list]) =>
                  list.more ? (
                    <p key={key}>More {key === "assignable" ? "people" : key} are available.</p>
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
        </div>
      )}
    </>
  );
}
