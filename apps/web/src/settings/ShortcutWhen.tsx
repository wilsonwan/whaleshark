import { Plus, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  descriptions,
  parseRule,
  ruleText,
  type Condition,
  type Rule,
  type Group,
} from "../commands";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { AnchoredPopover } from "../ui/Popover";
import { Select } from "../ui/Select";
import { Select as SearchSelect } from "../ui/SearchSelect";

const choices = (Object.keys(descriptions) as Condition[]).map((value) => ({
  value,
  label: descriptions[value] + " · " + value,
}));

function Blocks({
  rule,
  change,
  remove,
}: {
  rule: Rule;
  change: (next: Rule) => void;
  remove?: () => void;
}) {
  const leaf = "name" in rule;
  const controls = (
    <>
      {(leaf || remove || rule.not) && (
        <Button
          size="small"
          variant={rule.not ? "primary" : "quiet"}
          aria-pressed={!!rule.not}
          onClick={() => change({ ...rule, not: !rule.not })}
        >
          Not
        </Button>
      )}
      {remove && (
        <IconButton
          label={leaf ? "Remove condition" : "Remove group"}
          icon={<X />}
          onClick={remove}
        />
      )}
    </>
  );
  if (leaf)
    return (
      <div className="flex min-w-0 items-center gap-1">
        <SearchSelect<Condition>
          aria-label="Condition"
          items={choices}
          value={rule.name}
          onValueChange={(name) => change({ ...rule, name })}
        />
        {controls}
      </div>
    );
  const group = rule;
  function replace(items: Rule[]) {
    if (!items.length && remove) return remove();
    change({ ...group, items, not: items.length ? group.not : false });
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border-l-2 border-control pl-2">
      <div className="flex flex-wrap items-center gap-1">
        <Select<Group["mode"]>
          aria-label="Match"
          className="w-auto!"
          value={rule.mode}
          items={[
            { value: "all", label: "All" },
            { value: "any", label: "Any" },
          ]}
          onValueChange={(mode) => change({ ...rule, mode })}
        />
        <Button
          variant="quiet"
          size="small"
          icon={<Plus />}
          onClick={() => replace([...rule.items, { name: "inTerminal" }])}
        >
          Add condition
        </Button>
        <Button
          variant="quiet"
          size="small"
          icon={<Plus />}
          onClick={() => replace([...rule.items, { mode: "any", items: [{ name: "inComposer" }] }])}
        >
          Add group
        </Button>
        {controls}
      </div>
      {rule.items.map((item, index) => (
        <Blocks
          key={index}
          rule={item}
          change={(next) => replace(rule.items.with(index, next))}
          remove={() => replace(rule.items.filter((_, at) => at !== index))}
        />
      ))}
    </div>
  );
}

function blocks(text: string): Rule {
  if (!text.trim()) return { mode: "all", items: [] };
  const rule = parseRule(text);
  return "name" in rule ? { mode: "all", items: [rule] } : rule;
}

export function ShortcutWhen({
  label,
  value,
  save,
  recording,
}: {
  label: string;
  value: string;
  save: (text: string) => void;
  recording?: { button: () => HTMLElement | null; leave: () => void };
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<{ text: string; rule: Rule; error?: string }>();
  const errorId = useId();
  function edit(text: string) {
    try {
      setDraft({ text, rule: blocks(text) });
    } catch (error) {
      if (draft)
        setDraft({
          ...draft,
          text,
          error: error instanceof Error ? error.message : "Invalid rule.",
        });
    }
  }
  function close(escape: boolean) {
    setDraft(undefined);
    if (draft && !escape && !draft.error && draft.text.trim() !== value) save(draft.text.trim());
    if (recording) {
      const focus = document.activeElement;
      const button = recording.button();
      if (
        focus === document.body ||
        focus === anchor.current ||
        focus?.closest("[data-key-condition]")
      )
        button?.focus();
      else if (focus !== button) recording.leave();
    }
  }
  return (
    <>
      <Button
        size="small"
        variant="quiet"
        className="min-w-0 justify-start px-1 text-muted"
        data-shortcut-when={recording ? "" : undefined}
        aria-label={label}
        aria-description={value || "Always"}
        aria-haspopup="dialog"
        aria-expanded={!!draft}
        title={value || "Always"}
        ref={anchor}
        onBlur={(event) => {
          if (recording && !draft && event.relatedTarget !== recording.button()) recording.leave();
        }}
        onClick={() => edit(value)}
      >
        When <span className="truncate text-primary">{value || "Always"}</span>
      </Button>
      {draft && (
        <AnchoredPopover
          size="rule"
          label={label}
          anchor={() => anchor.current}
          finalFocus={() => (recording ? false : (anchor.current ?? true))}
          onClose={close}
        >
          <div data-key-condition="" className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <span className="mr-auto text-ui font-medium">When</span>
              <Button size="small" variant="quiet" onClick={() => edit("")}>
                Clear rule
              </Button>
              <Button size="small" disabled={!!draft.error} onClick={() => close(false)}>
                Done
              </Button>
            </div>
            <Input
              aria-label="Expression"
              mono
              value={draft.text}
              placeholder="Always"
              aria-invalid={!!draft.error}
              aria-describedby={draft.error ? errorId : undefined}
              className={draft.error ? "ring-2 ring-error text-error" : undefined}
              onChange={(event) => edit(event.target.value)}
            />
            {draft.error && (
              <p role="alert" id={errorId} className="text-small text-error wrap-anywhere">
                {draft.error} Use ! (Not), &amp;&amp; (All), || (Any) and parentheses.
              </p>
            )}
            <fieldset
              disabled={!!draft.error}
              inert={!!draft.error}
              className="min-w-0 disabled:opacity-50"
            >
              <Blocks
                rule={draft.rule}
                change={(rule) => setDraft({ rule, text: ruleText(rule) })}
              />
            </fieldset>
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}
