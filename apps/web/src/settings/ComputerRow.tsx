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

export const notConnectedHere =
  "The computer you chose is not connected here. Connect it, or choose another.";

/** Chooses the computer that does the work of a voice setting. Nothing shows for a single one
 * that is chosen. */
export function ComputerRow({
  computers,
  cloud,
  value,
  onChange,
}: {
  computers: readonly Computer[];
  /** Whether it talks to a cloud service rather than run a model. */
  cloud: boolean;
  /** A connection, `sessionComputer`, or null when this device has none to the one chosen. */
  value: string | null;
  onChange: (value: string) => void;
}) {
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
          placeholder="Not connected here"
          onValueChange={onChange}
        />
      )}
    />
  );
}
