import type { CloudProvider } from "@whaleshark/protocol";
import { localMachine } from "../desktop/server";
import { providerNames, unavailableLines } from "../dictation/display";
import {
  canDictate,
  chooseSpeech,
  cloudReady,
  differsBySession,
  sessionComputer,
  shownProvider,
  speechMachine,
  useSpeechChoice,
  useSpeechMachines,
  useSpeechStatuses,
  type SpeechChoice,
  type SpeechMachine,
} from "../dictation/place";
import type { DictationStatus } from "../dictation/source";
import { computerOf, inSentence, oncePerComputer } from "../machines";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import { useSource } from "../sessions";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select, type SelectItem } from "../ui/Select";
import { SettingsRow } from "./SettingsGroup";

const ofTheSession = "The computer of the session";

interface Place {
  /** The connection chosen, `sessionComputer`, or null when the one chosen is gone. */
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
      inSentence: machine ? inSentence(machine.name) : "a computer that is gone",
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

function stateLine(status: DictationStatus): string | undefined {
  if (status.status === "available") return status.engines ? undefined : "Needs a newer server";
  switch (status.reason) {
    case "not-connected":
      return "Not connected";
    case "no-dictation":
      return "No dictation. Update its server.";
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

function whereSoundGoes({ choice, model, cloud }: SpeechPlaces): string {
  const own = `Sound goes to ${model.inSentence} and no further.`;
  if (!choice.cloud) return own;
  const status = cloud.machine?.source?.state();
  const settings = status?.status === "available" ? status.state.cloud : undefined;
  if (!settings) return `Sound goes to ${cloud.inSentence}, and from there to the service.`;
  const provider = shownProvider(choice, settings);
  const name = providerNames[provider];
  return cloudReady(settings, provider)
    ? `Sound goes to ${cloud.inSentence}, and from there to ${name}.`
    : `Until ${name} has a key and is allowed, the model on ${model.inSentence} is used.`;
}

const kinds = [
  { value: "model", label: "A model on a computer" },
  { value: "cloud", label: "A cloud service" },
] as const;

/** The choices that hold for every connection: what turns speech into text, and on which computer. */
export function SpeechRows({ places }: { places: SpeechPlaces }) {
  const { choice, change, machines, statuses, differs } = places;
  const shown = choice.cloud ? places.cloud : places.model;
  const items: SelectItem<string>[] = [
    ...machines.map((machine, index) => {
      const status = statuses[index]!;
      const detail =
        stateLine(status) ?? (choice.cloud ? keyLine(status, choice.provider) : undefined);
      return {
        value: machine.id,
        label: machine.name,
        icon: <ConnectionIcon machine={machine.id} />,
        disabled: status.status === "available" && !status.engines,
        ...(machine.local && { note: "This computer" }),
        ...(detail && { detail }),
      };
    }),
    { value: sessionComputer, label: ofTheSession },
  ];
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
      {machines.length > 1 && (
        <SettingsRow
          name="Computer"
          description={choice.cloud ? "Holds the key and talks to the service" : "Runs the model"}
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-64"
              items={items}
              value={shown.value}
              placeholder="Choose a computer"
              onValueChange={(value) => {
                const machine = machines.find((row) => row.id === value);
                const computer = machine ? computerOf(machine) : sessionComputer;
                change(choice.cloud ? { cloudComputer: computer } : { modelComputer: computer });
              }}
            />
          )}
        />
      )}
      <p className="px-3.5 py-1.5 text-small text-muted wrap-anywhere">
        {whereSoundGoes(places)}
        {differs && " Until you choose, each computer keeps what was chosen for it before."}
      </p>
    </>
  );
}
