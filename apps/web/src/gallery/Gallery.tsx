import { Monitor, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { writeSavedSetting } from "../saved-settings/store";
import {
  fontPresetLabels,
  fontPresets,
  modeLabels,
  modes,
  uiScaleLabels,
  uiScales,
  useAppearance,
} from "../theme/appearance";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/Select";
import { cx } from "../ui/classes";
import { Specimens } from "./Specimens";
import { colourTokenGroups } from "./tokens";

export function Gallery() {
  return (
    <div className="min-h-screen bg-sheet">
      <header className="sticky top-0 z-10 border-b border-line bg-fill">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-6 py-3">
          <div className="mr-auto">
            <h1 className="text-title">Whaleshark</h1>
            <p className="text-small text-muted">Design foundations</p>
          </div>
          <AppearanceControls />
        </div>
      </header>
      <main id="gallery" className="mx-auto flex max-w-6xl flex-col gap-12 px-6 py-8">
        <Section title="Colour tokens">
          <ColourTokens />
        </Section>
        <Section title="Type roles">
          <TypeRoles />
        </Section>
        <Section title="Radii">
          <Radii />
        </Section>
        <Section title="Components">
          <Specimens />
        </Section>
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = `section-${title.toLowerCase().replaceAll(" ", "-")}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <h2 id={id} className="border-b border-line pb-2 text-title">
        {title}
      </h2>
      {children}
    </section>
  );
}

const modeIcons = { system: <Monitor />, light: <Sun />, dark: <Moon /> };
const modeOptions = modes.map((mode) => ({
  value: mode,
  label: modeLabels[mode],
  icon: modeIcons[mode],
}));

function AppearanceControls() {
  const appearance = useAppearance();
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <Control label="Mode" id="appearance-mode">
        <SegmentedControl
          aria-labelledby="appearance-mode"
          options={modeOptions}
          value={appearance.mode}
          onValueChange={(mode) => writeSavedSetting("theme", mode)}
        />
      </Control>
      <Control label="Font" id="appearance-font">
        <Select
          aria-labelledby="appearance-font"
          className="w-52"
          items={fontPresets.map((font) => ({ value: font, label: fontPresetLabels[font] }))}
          value={appearance.font}
          onValueChange={(font) => writeSavedSetting("font", font)}
        />
      </Control>
      <Control label="UI scale" id="appearance-scale">
        <SegmentedControl
          aria-labelledby="appearance-scale"
          options={uiScales.map((scale) => ({ value: scale, label: uiScaleLabels[scale] }))}
          value={appearance.scale}
          onValueChange={(scale) => writeSavedSetting("interfaceSize", scale)}
        />
      </Control>
    </div>
  );
}

function Control({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span id={id} className="text-small text-muted">
        {label}
      </span>
      {children}
    </div>
  );
}

function Swatch({ token, scheme }: { token: string; scheme: "light" | "dark" }) {
  const shadow = token === "--shadow-float";
  return (
    <span
      className={cx(
        "flex rounded-row border border-line bg-sheet p-2",
        scheme === "light" ? "scheme-light" : "scheme-dark",
      )}
    >
      <span
        className={cx("block h-6 w-14 rounded-mark", shadow ? "bg-control" : "border border-line")}
        style={shadow ? { boxShadow: `var(${token})` } : { background: `var(${token})` }}
      />
    </span>
  );
}

function ColourTokens() {
  return (
    <div className="grid grid-cols-1 gap-x-10 gap-y-6 lg:grid-cols-2">
      {colourTokenGroups.map(({ group, tokens }) => (
        <div key={group} className="flex flex-col gap-2">
          <div className="grid grid-cols-[auto_auto_1fr] items-end gap-x-3 text-meta text-subtle">
            <span className="w-18">Light</span>
            <span className="w-18">Dark</span>
            <span className="font-medium text-muted">{group}</span>
          </div>
          {tokens.map(([name, usage]) => (
            <div key={name} className="grid grid-cols-[auto_auto_1fr] items-center gap-x-3">
              <Swatch token={name} scheme="light" />
              <Swatch token={name} scheme="dark" />
              <div className="flex min-w-0 flex-col">
                <code className="truncate text-code">{name}</code>
                <span className="truncate text-small text-muted">{usage}</span>
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const typeRoles: ReadonlyArray<{
  role: string;
  spec: string;
  samples: ReadonlyArray<readonly [className: string, text: string]>;
}> = [
  {
    role: "Title",
    spec: "15px · 1.35 · 600",
    samples: [["text-title", "Implement SSH tunnel reconnect"]],
  },
  {
    role: "Prose",
    spec: "14.5px · 1.6 · 400",
    samples: [
      [
        "text-prose",
        "I found two causes in the tunnel lifecycle: dropped keepalives leave the local forward socket bound, and retry delays stayed fixed at 2s.",
      ],
    ],
  },
  {
    role: "UI",
    spec: "14px · 1.45 · 400, 500, 600",
    samples: [
      ["text-ui", "Add virtualized diff scroll"],
      ["text-ui font-medium", "Audit WebSocket reconnects"],
      ["text-ui font-semibold", "Benchmark Postgres pooler"],
    ],
  },
  {
    role: "Small",
    spec: "12.5px · 1.4 · 400, 500",
    samples: [
      ["text-small", "Default folder where Whaleshark creates managed worktrees."],
      ["text-small font-medium", "Stage all"],
    ],
  },
  {
    role: "Code",
    spec: "12.5px · 1.55 · 400 mono",
    samples: [
      [
        "font-code text-code",
        "await this.connectWithBackoff({ minMs: 500, maxMs: 30_000 }); // -> != =>",
      ],
    ],
  },
  {
    role: "Meta",
    spec: "11.5px · 1.35 · 400, 500",
    samples: [
      ["text-meta text-subtle", "build-linux · 14m · 1,234 tokens"],
      ["text-meta font-medium text-muted", "whaleshark"],
    ],
  },
  {
    role: "Micro",
    spec: "11px · 1.3 · 600",
    samples: [["text-micro", "Needs you"]],
  },
];

function TypeRoles() {
  return (
    <div className="flex flex-col divide-y divide-line rounded-card border border-line">
      {typeRoles.map(({ role, spec, samples }) => (
        <div key={role} className="grid grid-cols-1 gap-2 px-4 py-3 md:grid-cols-[10rem_1fr]">
          <div className="flex flex-col">
            <span className="text-small font-medium">{role}</span>
            <span className="text-meta text-subtle">{spec}</span>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            {samples.map(([className, text]) => (
              <p key={className} className={className}>
                {text}
              </p>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const radii: ReadonlyArray<readonly [token: string, value: string, className: string]> = [
  ["--radius-mark", "5px", "rounded-mark"],
  ["--radius-row", "10px", "rounded-row"],
  ["--radius-card", "14px", "rounded-card"],
  ["--radius-sheet", "16px", "rounded-sheet"],
  ["--radius-dialog", "18px", "rounded-dialog"],
  ["--radius-full", "9999px", "rounded-full"],
];

function Radii() {
  return (
    <div className="flex flex-wrap gap-6">
      {radii.map(([token, value, className]) => (
        <div key={token} className="flex flex-col items-start gap-2">
          <span
            className={cx("block size-14 border border-line-strong bg-fill-strong", className)}
          />
          <code className="text-code">{token}</code>
          <span className="text-meta text-subtle">{value}</span>
        </div>
      ))}
    </div>
  );
}
