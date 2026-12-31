import { useState } from "react";
import { Button } from "../ui/Button";

function channels(hex: string) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}

function components(hex: string) {
  const values = channels(hex);
  const [r, g, b] = values as [number, number, number];
  const high = Math.max(...values);
  const range = high - Math.min(...values);
  const sixths = !range
    ? 0
    : high === r
      ? (g - b) / range
      : high === g
        ? (b - r) / range + 2
        : (r - g) / range + 4;
  return {
    Hue: (sixths * 60 + 360) % 360,
    Saturation: high ? (range / high) * 100 : 0,
    Brightness: (high / 255) * 100,
  };
}

function toHex({ Hue, Saturation, Brightness }: ReturnType<typeof components>) {
  const channel = (offset: number) => {
    const k = (offset + Hue / 60) % 6;
    const blend = Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round((Brightness / 100) * (1 - (Saturation / 100) * blend) * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return "#" + channel(5) + channel(3) + channel(1);
}

export function ColourPicker({
  value,
  change,
  done,
}: {
  value: string;
  change: (value: string) => void;
  done: () => void;
}) {
  const [last, setLast] = useState(() => ({ value, parts: components(value) }));
  const parts = last.value === value ? last.parts : components(value);
  return (
    <div className="mt-2 space-y-2 rounded-card bg-sheet p-3 text-small">
      <div className="flex items-center gap-2">
        <span
          className="h-10 w-14 rounded-row border border-line"
          style={{ backgroundColor: value }}
        />
        <span className="flex-1 font-code">
          {value}
          <br />
          RGB {channels(value).join(", ")}
        </span>
        <Button size="small" onClick={done}>
          Done
        </Button>
      </div>
      {(["Hue", "Saturation", "Brightness"] as const).map((key) => (
        <label key={key} className="flex items-center gap-2">
          <span className="w-20">{key}</span>
          <input
            type="range"
            aria-label={key}
            className="min-w-0 flex-1 accent-accent"
            min={0}
            max={key === "Hue" ? 360 : 100}
            value={Math.round(parts[key])}
            onChange={(event) => {
              const next = { ...parts, [key]: event.currentTarget.valueAsNumber };
              const hex = toHex(next);
              setLast({ value: hex, parts: next });
              change(hex);
            }}
          />
          <span className="w-10 text-right tabular-nums text-muted">
            {Math.round(parts[key])}
            {key === "Hue" ? "°" : "%"}
          </span>
        </label>
      ))}
    </div>
  );
}
