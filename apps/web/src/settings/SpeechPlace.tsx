import { chosenOn, readSavedSetting } from "../saved-settings";
import type { CloudProvider } from "@whaleshark/protocol";
import type { ReactNode } from "react";
import { localMachine } from "../desktop/server";
import { useSpeechComputer } from "../dictation";
import { providerNames, unavailableLines } from "../dictation/display";
import {
  readyForSpeech,
  canDictate,
  chooseSpeech,
  missingForCloud,
  differsBySession,
  shownProvider,
  speechMachine,
  speechTarget,
  useSpeechChoice,
  useSpeechMachines,
  useSpeechStatuses,
  type SpeechChoice,
  type SpeechMachine,
} from "../dictation/place";
import type { DictationStatus } from "../dictation/source";
import { computerOf, inSentence, oncePerComputer, sessionComputer } from "../machines";
import { useSource } from "../sessions";
import { SegmentedControl } from "../ui/SegmentedControl";
import { MissingLine } from "./CloudRows";
import { ComputerRow, SpeechWarning } from "./ComputerRow";
import { SettingsRow } from "./SettingsGroup";
import { TooOld } from "../connection";

interface Place {
  /** The connection chosen, `sessionComputer`, or null when this device has none to the one chosen. */
  value: string | null;
  /** The connection whose settings are shown: the one chosen, or the one of the session. */
  machine: SpeechMachine | undefined;
  /** What to call it in a sentence. */
  inSentence: string;
}

export interface SpeechPlaces {
  choice: SpeechChoice;
  change: (change: Partial<SpeechChoice>) => void;
  machines: readonly SpeechMachine[];
  statuses: readonly DictationStatus[];
  model: Place;
  cloud: Place;
  /** Whether sessions differ by what an earlier version kept for their computers. */
  differs: boolean;
}

export function useSpeechPlaces(): SpeechPlaces {
  const reached = useSpeechMachines();
  const machines = oncePerComputer(reached, canDictate);
  const statuses = useSpeechStatuses(machines);
  const session = useSource().machineId ?? localMachine;
  const choice = useSpeechChoice(reached, session);
  const lookup = useSpeechComputer();
  const place = (computer: string | null): Place => {
    const on = speechMachine(computer, reached);
    const machine = reached.find((row) => row.id === (on ?? session));
    if (on === null)
      return {
        value: sessionComputer,
        machine: machine ?? reached[0],
        inSentence:
          machines.length > 1
            ? "the computer of the session"
            : inSentence(machine?.name ?? "this connection"),
      };
    return {
      value: machine?.id ?? null,
      machine,
      inSentence: inSentence(
        machine?.name ??
          (computer && lookup(computer).name) ??
          "a computer that is not connected here",
      ),
    };
  };
  return {
    choice,
    change: (next) => chooseSpeech(choice, next),
    machines,
    statuses,
    model: place(choice.modelComputer),
    cloud: place(choice.cloudComputer),
    differs: differsBySession(machines),
  };
}

const isOld = (status: DictationStatus) =>
  status.status === "available" ? !status.engines : status.reason === "no-dictation";

function stateLine(status: DictationStatus): string | undefined {
  if (status.status === "available" && status.state.dictating) return "Already dictating";
  if (status.status === "available") return status.engines ? undefined : "The server is too old";
  switch (status.reason) {
    case "not-connected":
      return "Not connected";
    case "no-dictation":
      return "The server is too old for dictation";
    default:
      return unavailableLines[status.reason];
  }
}

function keyLine(status: DictationStatus, provider: CloudProvider | undefined) {
  const entry =
    status.status === "available" &&
    status.state.cloud?.providers.find(({ id }) => id === provider);
  return entry && entry.keySet ? `Has a key for ${providerNames[entry.id]}` : undefined;
}

function whereSoundGoes(places: SpeechPlaces): ReactNode {
  const { choice, model, cloud } = places;
  const shown = choice.cloud ? cloud : model;
  const wanted = choice.cloud ? choice.cloudComputer : choice.modelComputer;
  function unavailable(place: Place) {
    const status = place.machine?.source?.state();
    return (
      place.value === null ||
      place.machine?.connected === false ||
      !status ||
      (status.status === "unavailable" && status.reason === "not-connected")
    );
  }
  function warning(computer: string, inCloud: boolean) {
    const ready = readyForSpeech(choice, places.machines, inCloud);
    return (
      <SpeechWarning
        computer={computer}
        cloud={inCloud}
        ready={ready}
        choose={(id) => {
          const machine = ready.find((row) => row.id === id);
          if (machine)
            places.change(
              inCloud
                ? { cloudComputer: computerOf(machine) }
                : { modelComputer: computerOf(machine) },
            );
        }}
      />
    );
  }
  if (wanted && wanted !== sessionComputer && unavailable(shown))
    return warning(wanted, choice.cloud);
  const own = `Sound goes to ${model.inSentence} and no further.`;
  if (!choice.cloud) return own;
  const status = cloud.machine?.source?.state();
  const settings = status?.status === "available" ? status.state.cloud : undefined;
  if (!settings) return `Sound goes to ${cloud.inSentence}, and from there to the service.`;
  const provider = shownProvider(choice, settings);
  const name = providerNames[provider];
  const missing = missingForCloud(settings, provider);
  if (!missing) return `Sound goes to ${cloud.inSentence}, and from there to ${name}.`;
  if (choice.modelComputer && choice.modelComputer !== sessionComputer && unavailable(model))
    return warning(choice.modelComputer, false);
  return (
    <MissingLine
      missing={missing}
      name={name}
      machine={cloud.inSentence}
      sends="what you dictate"
      until={`the model on ${model.inSentence} is used`}
    />
  );
}

const kinds = [
  { value: "model", label: "A model on a computer" },
  { value: "cloud", label: "A cloud service" },
] as const;

/** The choices that hold for every connection: what turns speech into text, and on which computer. */
export function SpeechRows({ places }: { places: SpeechPlaces }) {
  const { choice, change, machines, statuses, differs } = places;
  const session = useSource().machineId ?? localMachine;
  const target = speechTarget(choice, machines, session);
  const shown = choice.cloud ? places.cloud : places.model;
  const from = chosenOn(
    readSavedSetting("dictation.with") === null
      ? "dictation.computer"
      : choice.cloud
        ? "dictation.cloudComputer"
        : "dictation.modelComputer",
    (id) => machines.find((m) => computerOf(m) === id)?.name,
  );
  return (
    <>
      <SettingsRow
        name="Dictate with"
        control={(id) => (
          <SegmentedControl
            aria-labelledby={id}
            options={kinds}
            value={choice.cloud ? "cloud" : "model"}
            onValueChange={(kind) => change({ cloud: kind === "cloud" })}
          />
        )}
      />
      <ComputerRow
        computers={machines.map((machine, index) => {
          const status = statuses[index]!;
          return {
            ...machine,
            disabled: status.status === "available" && (!status.engines || status.state.dictating),
            detail:
              stateLine(status) ?? (choice.cloud ? keyLine(status, choice.provider) : undefined),
          };
        })}
        cloud={choice.cloud}
        wanted={choice.cloud ? choice.cloudComputer : choice.modelComputer}
        value={shown.value}
        onChange={(value) => {
          const machine = machines.find((row) => row.id === value);
          const computer = machine ? computerOf(machine) : sessionComputer;
          change(choice.cloud ? { cloudComputer: computer } : { modelComputer: computer });
        }}
      />
      <div className="px-3.5 py-1.5 text-small text-muted wrap-anywhere">
        {from ? <p>Chosen on {from}</p> : null}
        {!target.ok && target.outdated ? target.message : whereSoundGoes(places)}
        {differs && " Until you choose, each computer keeps what was chosen for it before."}
      </div>
      {machines.map(({ id, name }, index) =>
        isOld(statuses[index]!) ? (
          <TooOld key={id} machine={id} className="px-3.5 py-1.5 text-small">
            The server on {inSentence(name)} is too old to choose it here.
          </TooOld>
        ) : null,
      )}
    </>
  );
}
