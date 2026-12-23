import { savedSettings } from "@whaleshark/protocol";
import { useSavedSetting } from "../saved-settings";
import { nextZoom } from "../theme";
import { Stepper } from "../ui/Stepper";
import { SettingsRow } from "./SettingsGroup";

export function ZoomSetting({ description }: { description: string }) {
  const [zoom, setZoom] = useSavedSetting("interfaceSize");
  const { initial } = savedSettings.interfaceSize;
  return (
    <SettingsRow
      name="Zoom"
      description={description}
      control={() => (
        <Stepper
          name="Zoom"
          movesPage
          text={`${zoom} %`}
          smaller={nextZoom(zoom, -1)}
          larger={nextZoom(zoom, 1)}
          onValueChange={setZoom}
          onReset={zoom === initial ? undefined : () => setZoom(initial)}
        />
      )}
    />
  );
}

export function PixelSetting({
  setting,
  name,
}: {
  setting: "messageTextSize" | "codeTextSize";
  name: string;
}) {
  const [size, setSize] = useSavedSetting(setting);
  const { min, max, initial } = savedSettings[setting];
  return (
    <SettingsRow
      name={name}
      control={() => (
        <Stepper
          name={name}
          text={`${size} px`}
          smaller={size > min ? size - 1 : undefined}
          larger={size < max ? size + 1 : undefined}
          onValueChange={setSize}
          onReset={size === initial ? undefined : () => setSize(initial)}
        />
      )}
    />
  );
}
