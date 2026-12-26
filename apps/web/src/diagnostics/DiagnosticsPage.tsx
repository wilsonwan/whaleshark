import { Layers } from "lucide-react";
import { useState, type ReactNode } from "react";
import { reportRanges, type ReportRange } from "@whaleshark/protocol";
import { UpdateAll } from "../connection";
import { ConnectionIcon } from "../machines";
import { ready, useMinuteClock } from "../sessions";
import {
  keepRecord,
  listNames,
  SettingsGroup,
  SettingsPageBody,
  type SettingsTarget,
  SettingsRow,
  useTargetSetting,
  useEveryTarget,
} from "../settings";
import { Switch } from "../ui/Switch";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { giveFile } from "../ui/give-file";
import { Select } from "../ui/SearchSelect";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Findings } from "./Findings";
import { LongestTurns } from "./LongestTurns";
import { isEmpty, merge, type Read } from "./merge";
import { totalOf } from "./parts";
import { canSend, useReadings, type Reading } from "./reading";
import { ReceiverForm, ReceiverRow, type Editing } from "./Receiver";
import { exportAll, fileName } from "./save";
import { ThingsTable } from "./ThingsTable";
import { TimeColumns } from "./TimeColumns";
import { rangeNames } from "./words";

const everyComputer = "";
const ranges = reportRanges.map((value) => ({ value, label: rangeNames[value] }));
const about = "What was slow or failed on your computers lately.";
/** The start of a sentence. A name that a person gave stays as it is. */
const atStart = (name: string) => name.replace(/^this computer$/, "This computer");

function SaveButton({ readings, range }: { readings: readonly Reading[]; range: ReportRange }) {
  const [saving, setSaving] = useState(false);
  const [told, tell] = useState("");
  async function save() {
    setSaving(true);
    tell("");
    const now = Date.now();
    const { text, missing } = await exportAll(readings, range, now);
    setSaving(false);
    if (text) giveFile(fileName(now), new Blob([text], { type: "application/x-ndjson" }));
    const names = listNames(missing.map(({ name }) => name));
    if (missing.length > 0)
      tell(
        text
          ? `The file is without ${names}, which could not be read.`
          : `There is nothing to save: ${names} could not be read.`,
      );
    else if (!text) tell("There is nothing to save.");
  }
  return (
    <div
      className="ml-auto flex max-w-72 shrink-0 flex-col items-end gap-1"
      data-setting-name="Save to a file"
    >
      <Button disabled={saving} onClick={() => void save()}>
        {saving ? "Reading…" : "Save to a file"}
      </Button>
      <p role="status" className="text-right text-small text-muted empty:hidden">
        {told}
      </p>
    </div>
  );
}

function Quiet({ readings }: { readings: readonly Reading[] }) {
  const groups = new Map<string, Reading[]>();
  for (const row of readings) {
    const key = row.failure === undefined ? row.standing : "failure-" + row.failure;
    if (key !== "ask") groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return (
    <div className="flex flex-col gap-1.5 text-small text-muted empty:hidden">
      {Array.from(groups, ([key, rows]) => {
        const names = listNames(rows.map((row) => row.target.name));
        const many = rows.length > 1;
        const old = rows[0]!.standing === "too_old";
        const line = old
          ? `${atStart(names)} ${many ? "have" : "has"} an older server that cannot report this. Update ${many ? "them" : "it"}.`
          : rows[0]!.standing === "away"
            ? `${atStart(names)} ${many ? "are" : "is"} offline and left out.`
            : rows[0]!.standing === "off"
              ? `The record is off on ${names}.`
              : `${atStart(names)} could not be read. ${rows[0]!.failure}`;
        return (
          <div key={key} className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <p className="wrap-anywhere">{line}</p>
            {old && <UpdateAll only={rows.map((row) => row.target.machine)} />}
          </div>
        );
      })}
    </div>
  );
}

function RecordSwitch({ targets }: { targets: readonly SettingsTarget[] }) {
  const state = useTargetSetting(keepRecord, targets);
  const names = listNames(state.targets.map((target) => target.name));
  const [asking, ask] = useState(false);
  return (
    <>
      <SettingsRow
        name="Keep a record of what happened"
        description={
          state.mixed
            ? "Some records are off. Switch on for all connected computers."
            : "On all connected computers."
        }
        failure={state.failure}
        control={(id) => (
          <Switch
            aria-labelledby={id}
            checked={state.value === true}
            mixed={state.mixed}
            disabled={state.disabled}
            aria-busy={state.saving}
            onCheckedChange={(next) => {
              if (next) void state.write(true);
              else ask(true);
            }}
          />
        )}
        below={() => (
          <details className="text-small text-muted">
            <summary className="cursor-pointer">How this works</summary>
            <p>
              Each computer keeps times, counts and errors. No messages, names or code. Turning the
              record off deletes it. Saving includes all available records.
            </p>
          </details>
        )}
      />
      {asking && (
        <Dialog
          open
          title={`Turn off recording and delete the record on ${names}?`}
          onOpenChange={ask}
          footer={
            <>
              <Button onClick={() => ask(false)}>Cancel</Button>
              <Button
                disabled={state.disabled}
                onClick={() => {
                  ask(false);
                  void state.write(false);
                }}
              >
                Turn off and delete
              </Button>
            </>
          }
        />
      )}
    </>
  );
}

function RecordSettings({
  targets,
  shown,
}: {
  targets: readonly SettingsTarget[];
  shown: readonly SettingsTarget[];
}) {
  const [editing, edit] = useState<Editing>();
  const [closed, setClosed] = useState(0);
  return (
    <SettingsGroup title="The record">
      <RecordSwitch
        key={JSON.stringify(
          targets.map((t) => [t.machine, t.name, t.settings?.keepRecord, ready(t.connection)]),
        )}
        targets={targets}
      />
      {shown.filter(canSend).map((target) => (
        <ReceiverRow
          key={target.machine}
          target={target}
          several={shown.length > 1}
          closed={closed}
          edit={edit}
        />
      ))}
      {editing && (
        <ReceiverForm
          target={editing.target}
          saved={editing.saved}
          close={() => {
            edit(undefined);
            setClosed(closed + 1);
          }}
        />
      )}
    </SettingsGroup>
  );
}

function Blank({ className }: { className: string }) {
  return <div aria-hidden className={cx("rounded-row bg-fill", className)} />;
}

function Report({
  readings,
  range,
  several,
  status,
}: {
  readings: readonly Reading[];
  range: ReportRange;
  several: boolean;
  status: ReactNode;
}) {
  const now = useMinuteClock();
  const reads = readings.flatMap(({ target, report }): Read[] =>
    report ? [{ machine: target.machine ?? "", name: target.name, report }] : [],
  );
  const merged = merge(reads);
  const waiting = readings.filter(({ stale }) => stale);
  const hours = range === "day";
  const summary =
    reads.length === 0 ? (
      waiting.length > 0 ? (
        <>
          <p role="status" className="sr-only">
            Reading the record…
          </p>
          <Blank className="h-24" />
          <Blank className="h-48" />
        </>
      ) : null
    ) : waiting.length > 0 && merged.findings.length === 0 ? null : isEmpty(merged) ? (
      <p className="text-ui">Nothing was recorded in this time.</p>
    ) : (
      <SettingsGroup title="What happened">
        <Findings {...merged} several={several} range={range} now={now} />
      </SettingsGroup>
    );
  const sections = (
    <>
      {merged.columns.some(({ parts }) => totalOf(parts) > 0) && (
        <SettingsGroup title="Where the time went">
          <TimeColumns columns={merged.columns} hours={hours} />
        </SettingsGroup>
      )}
      {merged.things.length > 0 && (
        <SettingsGroup title="How long things take">
          <ThingsTable
            things={merged.things}
            columns={merged.columns}
            hours={hours}
            range={rangeNames[range]}
          />
        </SettingsGroup>
      )}
      {merged.turns.length > 0 && (
        <SettingsGroup title="Longest turns">
          <LongestTurns turns={merged.turns} several={several} />
        </SettingsGroup>
      )}
    </>
  );
  return (
    <div aria-busy={waiting.length > 0 || undefined} className="@container flex flex-col gap-7">
      {summary}
      {reads.length > 0 && waiting.length > 0 && (
        <p role="status" className="text-small text-muted">
          Still reading {listNames(waiting.map(({ target }) => target.name))}…
        </p>
      )}
      {status}
      {sections}
    </div>
  );
}

export function DiagnosticsPage() {
  const targets = useEveryTarget();
  const [chosen, choose] = useState(everyComputer);
  const [range, setRange] = useState<ReportRange>("week");
  const several = targets.length > 1;
  const own = targets.filter(({ machine }) => machine === chosen);
  const shown = own.length > 0 ? own : targets;
  const all = useReadings(targets, range);
  const readings = all.filter((row) => shown.includes(row.target));
  const off = readings.every(({ standing }) => standing === "off");
  const canSave = all.some((row) => row.standing !== "off");
  const status = (
    <>
      {off && <p className="text-ui">The record is off, so there is nothing to show.</p>}
      <Quiet readings={all.filter((row) => !off || row.standing !== "off")} />
      <RecordSettings targets={targets} shown={shown} />
    </>
  );
  return (
    <SettingsPageBody>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <p className="min-w-60 flex-1 py-1.5 text-small text-muted">{about}</p>
        {canSave && <SaveButton readings={all} range={range} />}
      </div>
      {(several || canSave) && (
        <div className="flex flex-wrap items-center gap-2">
          {several && (
            <div className="max-w-60 min-w-0">
              <Select
                aria-label="Computer"
                icon={own.length > 0 ? <ConnectionIcon machine={chosen} /> : <Layers />}
                items={[
                  { value: everyComputer, label: "All computers", icon: <Layers /> },
                  ...targets.map(({ machine, name }) => ({
                    value: machine ?? everyComputer,
                    label: atStart(name),
                    icon: <ConnectionIcon machine={machine ?? everyComputer} />,
                  })),
                ]}
                value={own.length > 0 ? chosen : everyComputer}
                onValueChange={choose}
              />
            </div>
          )}
          {canSave && (
            <SegmentedControl
              aria-label="Time"
              options={ranges}
              value={range}
              onValueChange={setRange}
            />
          )}
        </div>
      )}
      <Report
        readings={readings}
        range={range}
        several={several && own.length === 0}
        status={status}
      />
    </SettingsPageBody>
  );
}
