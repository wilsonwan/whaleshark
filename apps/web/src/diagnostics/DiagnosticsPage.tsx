import { Layers } from "lucide-react";
import { useState, type ReactNode } from "react";
import { reportRanges, type ReportRange } from "@whaleshark/protocol";
import { UpdateHere } from "../connection";
import { ConnectionIcon } from "../machines";
import { useMinuteClock } from "../sessions";
import {
  keepRecord,
  listNames,
  SettingsGroup,
  SettingsPageBody,
  type SettingsTarget,
  SwitchSetting,
  useEveryTarget,
} from "../settings";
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
const about = "What was slow or failed. Each computer keeps its own record.";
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

function Quiet({ reading: { target, standing, failure } }: { reading: Reading }) {
  const line =
    standing === "away"
      ? `${atStart(target.name)} is not connected.`
      : standing === "too_old"
        ? `The server on ${target.name} is too old to say what was slow or failed.`
        : failure !== undefined
          ? `${atStart(target.name)} could not be read. ${failure}`
          : standing === "off"
            ? `The record on ${target.name} is off.`
            : undefined;
  if (!line) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-small text-muted">
      <p className="wrap-anywhere">{line}</p>
      {standing === "too_old" && <UpdateHere machine={target.machine} />}
    </div>
  );
}

function RecordSwitches({ targets }: { targets: readonly SettingsTarget[] }) {
  const [editing, edit] = useState<Editing>();
  const [closed, setClosed] = useState(0);
  return (
    <SettingsGroup title="The record">
      {targets.map(({ machine, name }) => (
        <SwitchSetting
          key={machine}
          setting={keepRecord}
          {...(machine !== null && { own: machine })}
          name={
            targets.length > 1
              ? `Keep a record of what happened on ${name}`
              : "Keep a record of what happened"
          }
          description="Times, counts and errors only. No messages, names or code. Turning it off deletes it"
        />
      ))}
      {targets.filter(canSend).map((target) => (
        <ReceiverRow
          key={target.machine}
          target={target}
          several={targets.length > 1}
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
}: {
  readings: readonly Reading[];
  range: ReportRange;
  several: boolean;
}) {
  const now = useMinuteClock();
  const reads = readings.flatMap(({ target, report }): Read[] =>
    report ? [{ machine: target.machine ?? "", name: target.name, report }] : [],
  );
  const merged = merge(reads);
  const waiting = readings.filter(({ stale }) => stale);
  if (reads.length === 0)
    return waiting.length > 0 ? (
      <>
        <p role="status" className="sr-only">
          Reading the record…
        </p>
        <Blank className="h-24" />
        <Blank className="h-48" />
      </>
    ) : null;
  const hours = range === "day";
  const sections: ReactNode = isEmpty(merged) ? (
    <p className="text-ui">Nothing was recorded in this time.</p>
  ) : (
    <>
      <SettingsGroup title="Worth a look">
        <Findings {...merged} several={several} range={range} now={now} />
      </SettingsGroup>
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
  const late = waiting.filter(({ report }) => !report);
  return (
    <div
      aria-busy={waiting.length > 0 || undefined}
      className={cx(
        "@container flex flex-col gap-7 transition-opacity",
        waiting.some(({ report }) => report) && "opacity-60 delay-300",
      )}
    >
      {late.length > 0 && (
        <p role="status" className="text-small text-muted">
          Still reading {listNames(late.map(({ target }) => target.name))}…
        </p>
      )}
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
  const readings = useReadings(shown, range);
  const off = readings.every(({ standing }) => standing === "off");
  return (
    <SettingsPageBody>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <p className="min-w-60 flex-1 py-1.5 text-small text-muted">{about}</p>
        {!off && <SaveButton readings={readings} range={range} />}
      </div>
      {(several || !off) && (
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
          {!off && (
            <SegmentedControl
              aria-label="Time"
              options={ranges}
              value={range}
              onValueChange={setRange}
            />
          )}
        </div>
      )}
      {off ? (
        <p className="text-ui">The record is off, so there is nothing to show.</p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5 empty:hidden">
            {readings.map((reading) => (
              <Quiet key={reading.target.machine} reading={reading} />
            ))}
          </div>
          <Report readings={readings} range={range} several={several && own.length === 0} />
        </>
      )}
      <RecordSwitches targets={shown} />
    </SettingsPageBody>
  );
}
