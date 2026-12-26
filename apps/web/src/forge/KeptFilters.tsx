import {
  byteLength,
  maxSavedSettingValueBytes,
  savedSettings,
  type ForgePullRequestFilter,
  type KeptFilter,
} from "@whaleshark/protocol";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { useSavedSetting } from "../saved-settings";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import type { Fields } from "./navigation";

function fieldsFor({ labels, draft, ...fields }: ForgePullRequestFilter): Fields {
  return {
    state: "open",
    sort: "updated",
    ...fields,
    ...(draft !== undefined && { draft: draft ? "yes" : "no" }),
    ...Object.fromEntries((labels ?? []).map((label, i) => ["label" + i, label])),
  };
}

export function KeptFilters({
  tab,
  current,
  apply,
}: {
  tab: "issues" | "pullRequests";
  current: ForgePullRequestFilter | undefined;
  apply: (fields: Fields) => void;
}) {
  const key = tab === "issues" ? "forge.issueFilters" : "forge.pullRequestFilters";
  const [items, write] = useSavedSetting(key);
  const [menu, setMenu] = useState<string>();
  const [editing, edit] = useState<string>();
  const [name, setName] = useState("");
  const [removed, remove] = useState<{ item: KeptFilter; index: number }>();
  const [failure, fail] = useState(false);
  const room = items.length < savedSettings[key].max;
  const next = name.trim();
  const duplicate = items.some((item) => item.name === next && item.name !== editing);
  function begin(before: string) {
    setMenu(undefined);
    edit(before);
    setName(before);
  }
  function save(values: KeptFilter[]) {
    if (byteLength(JSON.stringify(values)) > maxSavedSettingValueBytes) {
      fail(true);
      return;
    }
    write(values);
    fail(false);
    edit(undefined);
    setMenu(undefined);
    remove(undefined);
  }
  const allowed =
    next.length > 0 &&
    !/\p{Cc}/u.test(next) &&
    !duplicate &&
    (editing ? items.some((item) => item.name === editing) : room && !!current);
  const editor = editing !== undefined && (
    <>
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (!allowed) return;
          if (editing)
            save(items.map((item) => (item.name === editing ? { ...item, name: next } : item)));
          else if (current) save([...items, { name: next, filter: current }]);
        }}
      >
        <Input
          className="flex-1"
          aria-label="Name"
          placeholder="Name"
          autoFocus
          maxLength={64}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <Button size="small" variant="quiet" onClick={() => edit(undefined)}>
          Cancel
        </Button>
        <Button type="submit" size="small" disabled={!allowed}>
          Save
        </Button>
      </form>
      {duplicate && <p className="text-muted">Choose another name.</p>}
    </>
  );
  const rows = items.map((item, index) => (
    <div key={item.name}>
      <div className="flex items-center">
        <Button
          size="small"
          variant="quiet"
          className="flex-1 justify-start"
          onClick={() => apply(fieldsFor(item.filter))}
        >
          {item.name}
        </Button>
        <IconButton
          label={"More for " + item.name}
          icon={<Ellipsis />}
          aria-expanded={menu === item.name}
          onClick={() => {
            edit(undefined);
            setMenu(menu === item.name ? undefined : item.name);
          }}
        />
      </div>
      {editing === item.name && editor}
      {menu === item.name && (
        <div className="flex flex-wrap">
          <Button size="small" variant="quiet" onClick={() => begin(item.name)}>
            Rename
          </Button>
          {current && (
            <Button
              size="small"
              variant="quiet"
              onClick={() =>
                save(items.map((value) => (value === item ? { ...item, filter: current } : value)))
              }
            >
              Use current filters
            </Button>
          )}
          <Button
            size="small"
            variant="quiet"
            onClick={() => {
              save(items.filter((value) => value !== item));
              remove({ item, index });
            }}
          >
            Remove
          </Button>
        </div>
      )}
    </div>
  ));
  if (removed && room && !items.some((item) => item.name === removed.item.name))
    rows.splice(
      removed.index,
      0,
      <Button
        key={removed.item.name}
        size="small"
        variant="quiet"
        onClick={() => save(items.toSpliced(removed.index, 0, removed.item))}
      >
        Undo
      </Button>,
    );
  return (
    <div className="col-span-2 flex min-w-0 flex-col gap-1 text-small">
      {rows}
      {editing === ""
        ? editor
        : room &&
          current && (
            <Button size="small" variant="quiet" className="self-start" onClick={() => begin("")}>
              Keep these filters
            </Button>
          )}
      {failure && (
        <p role="alert" className="text-error">
          No room for these filters.
        </p>
      )}
    </div>
  );
}
