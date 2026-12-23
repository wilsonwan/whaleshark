import { Mic } from "lucide-react";
import { dictationShortcut } from "../dictation";
import { IconButton } from "../ui/IconButton";
import type { Bar } from "./dictate";

export function MicrophoneButton({
  bar,
  disabled,
  records = false,
  onPress,
}: {
  bar: Bar | undefined;
  disabled: boolean;
  /** Whether it records to send the sound as it is. */
  records?: boolean;
  onPress: () => void;
}) {
  return (
    <IconButton
      label={records ? "Record" : "Dictate"}
      shortcut={dictationShortcut}
      icon={<Mic />}
      pressed={bar?.kind === "listening" || bar?.kind === "recording"}
      disabled={disabled || bar?.kind === "transcribing" || bar?.kind === "downloading"}
      onPressedChange={onPress}
    />
  );
}
