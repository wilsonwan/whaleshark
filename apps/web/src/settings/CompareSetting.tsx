import { useState } from "react";
import { Button } from "../ui/Button";
import { Popover } from "../ui/Popover";
import { SettingsRow } from "./SettingsGroup";

export type Compared<Value> = { id: string; name: string } & (
  | { reason: string }
  | { value: Value; detail?: string; save: (value: Value) => Promise<string | undefined> }
);

export function CompareSetting<Value extends string | boolean | number>({
  name,
  description,
  computers,
  show,
}: {
  name: string;
  description?: string;
  computers: Compared<Value>[];
  show: (value: Value) => string;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [report, setReport] = useState<string[]>([]);
  const groups = new Map<Value, Compared<Value>[]>();
  const unavailable: string[] = [];
  for (const computer of computers) {
    if ("reason" in computer) {
      unavailable.push(`${computer.name} · ${computer.reason}`);
      continue;
    }
    const group = groups.get(computer.value) ?? [];
    group.push(computer);
    groups.set(computer.value, group);
  }
  const values = [...groups.keys()];
  const summary =
    values.length > 1 ? "Values differ" : values.length ? show(values[0]!) : "Unavailable";

  async function apply(value: Value) {
    if (saving) return;
    setSaving(true);
    setReport([]);
    const results = await Promise.all(
      computers.map(async (computer) => {
        if ("reason" in computer) return `${computer.name} · Skipped (${computer.reason})`;
        if (computer.value === value) return;
        try {
          const error = await computer.save(value);
          if (error) return `${computer.name} · ${error}`;
        } catch {
          return `${computer.name} · Save unconfirmed`;
        }
      }),
    );
    setReport(results.filter((line) => line !== undefined));
    setSaving(false);
  }

  const status = saving ? "Saving…" : report.join("\n");
  return (
    <SettingsRow
      name={name}
      description={description}
      note={
        !open && status ? (
          <span role="status" className="text-small whitespace-pre-line">
            {status}
          </span>
        ) : null
      }
      control={() => (
        <Popover
          label={name}
          open={open}
          onOpenChange={setOpen}
          size="large"
          trigger={<Button aria-label={`${name} · ${summary}`}>{summary}</Button>}
        >
          <strong className="text-ui">{name}</strong>
          {values.map((value) => (
            <div key={String(value)} className="flex flex-col items-start gap-1 text-ui">
              <strong>{show(value)}</strong>
              {groups.get(value)!.map((computer) => (
                <span key={computer.id} className="text-small wrap-anywhere">
                  {computer.name}
                  {"detail" in computer && computer.detail ? ` · ${computer.detail}` : ""}
                </span>
              ))}
              {values.length > 1 && (
                <Button
                  size="small"
                  disabled={saving}
                  aria-label={`Use this on all connected computers · ${show(value)}`}
                  onClick={() => void apply(value)}
                >
                  Use this on all connected computers
                </Button>
              )}
            </div>
          ))}
          {unavailable.length > 0 && (
            <div className="text-small text-muted whitespace-pre-line wrap-anywhere">
              Unavailable{"\n"}
              {unavailable.join("\n")}
            </div>
          )}
          <p role="status" className="text-small whitespace-pre-line wrap-anywhere">
            {status}
          </p>
        </Popover>
      )}
    />
  );
}
