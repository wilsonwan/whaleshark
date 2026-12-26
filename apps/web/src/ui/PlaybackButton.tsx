import { Pause, Play } from "lucide-react";
import { IconButton } from "./IconButton";
export function PlaybackButton({
  playing,
  label,
  disabled,
  onClick,
}: {
  playing: boolean;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      label={`${playing ? "Pause" : "Play"} ${label}`}
      icon={playing ? <Pause /> : <Play />}
      disabled={disabled}
      onClick={onClick}
    />
  );
}
