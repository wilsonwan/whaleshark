import { Button } from "../ui/Button";
import { speechWarning, useSpeechComputer } from "../dictation";
import { ConnectionIcon, sessionComputer } from "../machines";
import { Select, type SelectItem } from "../ui/Select";
import { SettingsRow } from "./SettingsGroup";

interface Computer {
  /** Its connection. */
  id: string;
  name: string;
  local: boolean;
  disabled?: boolean;
  detail?: string | undefined;
}

export function SpeechWarning({
  computer,
  cloud,
  ready,
  choose,
}: {
  computer: string;
  cloud: boolean;
  ready: readonly { id: string; name: string }[];
  choose: (id: string) => void;
}) {
  const { name, connect, saved } = useSpeechComputer()(computer);
  const only = ready.length === 1 ? ready[0] : undefined;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span>{speechWarning(name, cloud)}</span>
      <Button onClick={connect}>{saved ? "Connect" : "Open Connections"}</Button>
      {only && <Button onClick={() => choose(only.id)}>Use {only.name}</Button>}
    </div>
  );
}

/** Chooses the computer that does the work of a voice setting. Nothing shows for a single one
 * that is chosen. */
export function ComputerRow({
  computers,
  wanted,
  cloud,
  value,
  onChange,
}: {
  computers: readonly Computer[];
  wanted: string | null;
  /** Whether it talks to a cloud service rather than run a model. */
  cloud: boolean;
  /** A connection, `sessionComputer`, or null when this device has none to the one chosen. */
  value: string | null;
  onChange: (value: string) => void;
}) {
  const lookup = useSpeechComputer();
  if (computers.length < 2 && value !== null) return null;
  const items: SelectItem<string>[] = [
    ...computers.map(({ id, name, local, disabled, detail }) => ({
      value: id,
      label: name,
      icon: <ConnectionIcon machine={id} />,
      ...(disabled && { disabled }),
      ...(local && { note: "This computer" }),
      ...(detail && { detail }),
    })),
    { value: sessionComputer, label: "The computer of the session" },
  ];
  return (
    <SettingsRow
      name="Computer"
      description={cloud ? "Holds the key and talks to the service" : "Runs the model"}
      control={(id) => (
        <Select
          aria-labelledby={id}
          className="w-64"
          items={items}
          value={value}
          placeholder={(wanted && lookup(wanted).name) || "Not connected here"}
          onValueChange={onChange}
        />
      )}
    />
  );
}
