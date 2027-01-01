import { useEffect, useState, useRef, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import {
  fontScales,
  type Device,
  type DeviceConditionChange,
  type DeviceConditions,
} from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import type { ShownScreen } from "./source";

type Props = { device: Device; screen: ShownScreen | undefined };
type Kind = DeviceConditionChange["kind"];
const percent = (value: number) =>
  new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 15 }).format(value);
const names = {
  light: "Light",
  dark: "Dark",
  auto: "Automatic",
  normal: "Normal",
  slow: "Slow mobile",
  fast: "Fast mobile",
};

export function TestConditions({ device, screen }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      title="Test conditions"
      size="narrow"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <IconButton label="Test conditions" icon={<SlidersHorizontal />} disabled={!screen} />
      }
    >
      {open && <Settings device={device} screen={screen} />}
    </Dialog>
  );
}

function Settings({ device, screen }: Props) {
  const [values, setValues] = useState<DeviceConditions>();
  const [failure, setFailure] = useState<{ kind: Kind | undefined; message: string }>();
  const [busy, setBusy] = useState(true);
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const requests = useRef({ latest: 0 });
  const [retry, reload] = useState(0);
  useEffect(() => {
    if (!screen) return;
    const pending = requests.current;
    const run = ++pending.latest;
    setBusy(true);
    void screen.conditions().then((result) => {
      if (run !== pending.latest) return;
      setBusy(false);
      if (result.ok) {
        setValues(result.value);
        setFailure(undefined);
      } else setFailure({ kind: undefined, message: result.failure.message });
    });
    return () => {
      pending.latest++;
    };
  }, [screen, retry]);
  const disabled = !screen || busy;
  const apply = async (change: DeviceConditionChange) => {
    if (!screen || busy) return;
    setBusy(true);
    const pending = requests.current;
    const run = ++pending.latest;
    const result = await screen.conditions(change);
    if (run !== pending.latest) return;
    setBusy(false);
    if (result.ok) {
      setValues(result.value);
      setFailure(undefined);
    } else setFailure({ kind: change.kind, message: result.failure.message });
  };
  const sendLocation = () => {
    const lat = Number(latitude),
      lon = Number(longitude);
    if (
      ![latitude, longitude].every((text) => /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text.trim())) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      setFailure({
        kind: "location",
        message: "Enter latitude from −90 to 90 and longitude from −180 to 180.",
      });
      return;
    }
    void apply({ kind: "location", latitude: lat, longitude: lon });
  };
  function section(kind: Kind, label: string, choices: ReactNode) {
    const available = values?.available.includes(kind);
    return (
      <div className="space-y-2 border-t border-line py-2">
        <p className="font-medium">{label}</p>
        {available ? (
          <div className="flex flex-wrap items-center gap-2">{choices}</div>
        ) : (
          <p className="text-small text-muted">Unavailable on this device</p>
        )}
        {failure?.kind === kind && (
          <p role="alert" className="text-small text-error">
            {failure.message}
          </p>
        )}
      </div>
    );
  }
  return (
    <>
      <p className="wrap-anywhere text-muted">
        {device.name} · {values?.app ?? "App unknown"}
      </p>
      {!screen ? (
        <p role="status">Waiting for the picture…</p>
      ) : (
        busy && <p role="status">Checking settings…</p>
      )}
      {failure && !failure.kind && (
        <>
          <p role="alert">{failure.message}</p>
          <Button disabled={disabled} onClick={() => reload((n) => n + 1)}>
            Try again
          </Button>
        </>
      )}
      {values && (
        <>
          {section(
            "appearance",
            "Appearance",
            (["light", "dark", "auto"] as const).map((value) => (
              <Button
                size="small"
                key={value}
                aria-pressed={values.appearance === value}
                variant={values.appearance === value ? "primary" : "default"}
                disabled={disabled}
                onClick={() => void apply({ kind: "appearance", value })}
              >
                {names[value]}
              </Button>
            )),
          )}
          {section(
            "fontScale",
            "Text size" + (values.fontScale ? " · " + percent(values.fontScale) : ""),
            fontScales.map((value) => (
              <Button
                key={value}
                size="small"
                aria-pressed={values.fontScale === value}
                variant={values.fontScale === value ? "primary" : "default"}
                disabled={disabled}
                onClick={() => void apply({ kind: "fontScale", value })}
              >
                {percent(value)}
              </Button>
            )),
          )}
          {device.kind === "emulator" && (
            <>
              {section(
                "location",
                "Location",
                <>
                  {values.location && (
                    <p className="w-full text-small text-muted">
                      Last location sent · {values.location.latitude}, {values.location.longitude}
                    </p>
                  )}
                  <div className="flex w-full gap-2">
                    <label>
                      Latitude
                      <Input
                        value={latitude}
                        disabled={disabled}
                        onChange={(event) => setLatitude(event.currentTarget.value)}
                      />
                    </label>
                    <label>
                      Longitude
                      <Input
                        value={longitude}
                        disabled={disabled}
                        onChange={(event) => setLongitude(event.currentTarget.value)}
                      />
                    </label>
                  </div>
                  <Button size="small" disabled={disabled} onClick={sendLocation}>
                    Apply
                  </Button>
                </>,
              )}
              {section(
                "network",
                "Network" + (values.network ? "" : " · Custom or unknown"),
                (["normal", "slow", "fast"] as const).map((value) => (
                  <Button
                    key={value}
                    size="small"
                    aria-pressed={values.network === value}
                    variant={values.network === value ? "primary" : "default"}
                    disabled={disabled}
                    onClick={() => void apply({ kind: "network", value })}
                  >
                    {names[value]}
                  </Button>
                )),
              )}
              {values.available.includes("folded") &&
                values.folded !== undefined &&
                section(
                  "folded",
                  "Posture",
                  <Button
                    disabled={disabled}
                    onClick={() => void apply({ kind: "folded", value: !values.folded })}
                  >
                    {values.folded ? "Unfold" : "Fold"}
                  </Button>,
                )}
            </>
          )}
        </>
      )}
    </>
  );
}
