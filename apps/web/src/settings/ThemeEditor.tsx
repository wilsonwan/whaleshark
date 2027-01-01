import {
  createContext,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import type { DesktopWindow } from "../desktop";
import { sameValue, writeSavedSetting } from "../saved-settings";
import { newKey } from "../sessions";
import {
  customThemes,
  derive,
  presets,
  previewTheme,
  saveCustomTheme,
  simpleBackground,
  type ColourTheme,
} from "../theme";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { ColourPicker } from "./ColourPicker";
import { labels, type ColourRole } from "./colour-roles";
import { Highlights, Inspector } from "./ThemeInspection";
import { ThemePanel } from "./ThemePanel";

interface Start {
  theme: ColourTheme;
  existing: string | undefined;
  key: string;
}

interface Controls {
  begin: (theme: ColourTheme, existing?: string) => void;
  deleted: (id: string) => void;
}

const Editor = createContext<Controls | null>(null);

export function useThemeEditor() {
  const controls = useContext(Editor);
  if (!controls) throw new Error("Theme choices need a theme editor");
  return controls;
}

function taken(others: ColourTheme[], name: string) {
  return [...presets.light, ...presets.dark, ...others].some((item) => item.name === name);
}

function unique(theme: ColourTheme) {
  const others = [...customThemes().values()];
  const base = theme.name.trim();
  let name = base;
  for (let copy = 1; taken(others, name); copy++) {
    const suffix = copy === 1 ? " copy" : " copy " + copy;
    name = base.slice(0, 64 - suffix.length) + suffix;
  }
  return { ...theme, name };
}

type Replace = (start: Start | null, deleted?: string) => void;

export function ThemeEditorHost({
  children,
  guard,
  desktop,
}: {
  children: ReactNode;
  guard?: Ref<() => boolean>;
  desktop?: DesktopWindow | undefined;
}) {
  const [start, setStart] = useState<Start | null>(null);
  const request = useRef<Replace>(null);
  const controls: Controls = {
    begin(theme, existing) {
      const next = { theme: existing ? theme : unique(theme), existing, key: newKey() };
      if (request.current) request.current(next);
      else setStart(next);
    },
    deleted(id) {
      if (id === start?.existing) request.current?.(null, id);
    },
  };
  return (
    <Editor.Provider value={controls}>
      {children}
      {start &&
        createPortal(
          <ThemeEditor
            key={start.key}
            start={start}
            request={request}
            replace={setStart}
            guard={guard}
            desktop={desktop}
          />,
          document.body,
        )}
    </Editor.Provider>
  );
}

const groups: { title: string; roles: ColourRole[] }[] = [
  { title: "Surfaces", roles: ["background", "surface", "selection"] },
  { title: "Content and controls", roles: ["text", "accent", "border"] },
];

const simple: ColourRole[] = ["background", "accent"];
const hex = /^#[a-fA-F0-9]{6}$/;

function ThemeEditor({
  start,
  request,
  replace,
  guard,
  desktop,
}: {
  start: Start;
  request: Ref<Replace>;
  replace: (start: Start | null) => void;
  guard: Ref<() => boolean> | undefined;
  desktop: DesktopWindow | undefined;
}) {
  const [theme, change] = useState(start.theme);
  const [existing, edit] = useState(start.existing);
  const [next, ask] = useState<Start | null>();
  const [collapsed, collapse] = useState(false);
  const [advanced, expand] = useState(true);
  const [query, filter] = useState("");
  const [invalid, setInvalid] = useState<Partial<Record<ColourRole, string>>>({});
  const [picker, openPicker] = useState<ColourRole>();
  const [inspecting, inspect] = useState(false);
  const [highlight, mark] = useState<ColourRole>();
  const [focus, reveal] = useState<ColourRole>();
  const [error, fail] = useState("");
  const result = derive(theme);
  const adjustments = groups
    .flatMap(({ roles }) => roles)
    .filter((role) => theme[role] !== result.adjusted[role])
    .map((role) => labels[role] + " " + result.adjusted[role]);
  const bad = Object.keys(invalid).length > 0;
  const dirty = bad || !sameValue(theme, start.theme);
  const switching = !!existing && theme.scheme !== start.theme.scheme;

  useLayoutEffect(() => {
    previewTheme(theme);
  }, [theme]);
  useLayoutEffect(() => () => previewTheme(), []);

  function clear() {
    openPicker(undefined);
    inspect(false);
    mark(undefined);
  }

  function close(replacement: Start | null = null, deleted?: string) {
    if (deleted && dirty) return;
    clear();
    if (dirty) ask(replacement);
    else replace(replacement);
  }

  useImperativeHandle(request, () => close);
  useImperativeHandle(guard, () => () => {
    if (dirty) close();
    return !dirty;
  });

  useLayoutEffect(() => {
    if (!dirty) return;
    function hold(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
      if (desktop) {
        event.stopImmediatePropagation();
        desktop.cancelClose?.();
        clear();
        ask(null);
      }
    }
    window.addEventListener("beforeunload", hold, true);
    return () => window.removeEventListener("beforeunload", hold, true);
  }, [dirty, desktop]);

  useLayoutEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (next !== undefined) return;
      if (picker) openPicker(undefined);
      else if (inspecting) inspect(false);
      else if (highlight) mark(undefined);
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [next, picker, inspecting, highlight]);

  function pick(role: ColourRole) {
    clear();
    collapse(false);
    expand(true);
    filter("");
    reveal(role);
  }

  useLayoutEffect(() => {
    if (!focus) return;
    const input = document.querySelector<HTMLInputElement>('[data-colour-field="' + focus + '"]');
    input?.scrollIntoView?.({ block: "nearest" });
    input?.focus({ preventScroll: true });
    input?.select();
    reveal(undefined);
  }, [focus]);

  function update(value: ColourTheme) {
    fail("");
    change(value);
  }

  function colour(role: ColourRole, value?: string) {
    const errors = { ...invalid };
    if (value !== undefined && !hex.test(value)) {
      setInvalid({ ...errors, [role]: value });
      return;
    }
    delete errors[role];
    setInvalid(errors);
    if (!advanced && role === "background" && value) {
      update(simpleBackground(theme, value));
    } else {
      const changed = { ...theme, [role]: value };
      if (value === undefined) delete changed.selection;
      update(changed);
    }
  }

  function save() {
    if (bad) return;
    const latest = customThemes();
    const after = next ?? null;
    ask(undefined);
    collapse(false);
    const saved = existing && latest.get(existing);
    if (existing && !sameValue(saved, start.theme)) {
      edit(undefined);
      change(unique(theme));
      fail(
        saved
          ? "This theme changed elsewhere. Save again to keep a separate copy."
          : "This theme was deleted elsewhere. Save again to keep a separate copy.",
      );
      return;
    }
    const replaceId = switching ? undefined : existing;
    const name =
      switching && theme.name === start.theme.name ? unique(theme).name : theme.name.trim();
    const others = [...latest].filter(([id]) => id !== replaceId).map(([, item]) => item);
    if (!name || name.length > 64 || /\p{Cc}/u.test(name))
      return fail("Use a name of 1 to 64 characters.");
    if (taken(others, name)) return fail("Choose a different name.");
    if (others.length >= 64) return fail("Delete a theme to make room.");
    const id = replaceId ?? newKey();
    saveCustomTheme(id, { ...result.adjusted, name });
    writeSavedSetting(theme.scheme === "light" ? "theme.light" : "theme.dark", id);
    if (after && after.existing === id) {
      replace({ ...after, theme: { ...result.adjusted, name } });
    } else {
      replace(after && !after.existing ? { ...after, theme: unique(after.theme) } : after);
    }
  }

  function field(role: ColourRole) {
    const name = labels[role];
    const value = theme[role] ?? result.tokens["--bg-window-chosen"]!;
    const opened = picker === role;
    const wrong = invalid[role] !== undefined;
    return (
      <div key={role}>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label={"Pick " + name}
            aria-expanded={opened}
            className="size-8 shrink-0 rounded-row border border-line-strong"
            style={{ backgroundColor: value }}
            onClick={() => {
              clear();
              if (!opened) openPicker(role);
            }}
          />
          <button
            type="button"
            className="min-w-0 flex-1 text-left text-small font-medium hover:underline aria-pressed:text-accent"
            aria-pressed={highlight === role}
            onClick={() => {
              clear();
              if (highlight !== role) mark(role);
            }}
          >
            {name}
          </button>
          <Input
            mono
            className="max-w-29"
            aria-label={name}
            aria-invalid={wrong}
            data-colour-field={role}
            spellCheck={false}
            value={invalid[role] ?? value}
            onChange={(event) => colour(role, event.target.value)}
          />
        </div>
        {role === "selection" && (
          <button
            type="button"
            className="ml-10 text-small text-accent enabled:hover:underline disabled:text-muted"
            disabled={!theme.selection && !wrong}
            onClick={() => {
              colour(role);
              openPicker(undefined);
            }}
          >
            {theme.selection || wrong ? "Use automatic selection colour" : "Automatic"}
          </button>
        )}
        {opened && (
          <ColourPicker
            value={value}
            change={(hex) => colour(role, hex)}
            done={() => openPicker(undefined)}
          />
        )}
      </div>
    );
  }

  const shown = groups.map(({ title, roles }) => ({
    title,
    roles: roles.filter((role) => labels[role].toLowerCase().includes(query.trim().toLowerCase())),
  }));

  return (
    <>
      <ThemePanel
        collapsed={collapsed}
        collapse={() => {
          clear();
          collapse(!collapsed);
        }}
        inspecting={inspecting}
        inspect={() => {
          clear();
          inspect(!inspecting);
        }}
        close={() => close()}
        footer={
          <>
            {error && (
              <p role="alert" className="w-full text-small text-error">
                {error}
              </p>
            )}
            {bad && (
              <p role="alert" className="w-full text-small text-error">
                Use # and six hexadecimal digits for{" "}
                {Object.keys(invalid)
                  .map((key) => labels[key as ColourRole])
                  .join(", ")}
                .
              </p>
            )}
            {result.changed && (
              <p role="status" className="w-full text-small text-muted">
                Colours adjusted for readability. Save keeps {adjustments.join(", ")}.
              </p>
            )}
            {result.syntaxAdjusted && (
              <p role="status" className="w-full text-small text-muted">
                Code colours adjusted for readable text.
              </p>
            )}
            <Button onClick={() => close()}>Cancel</Button>
            <Button variant="primary" disabled={bad} onClick={save}>
              Save theme
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-small font-medium">
            Theme name
            <Input
              maxLength={64}
              value={theme.name}
              onChange={(event) => update({ ...theme, name: event.target.value })}
            />
          </label>
          <div className="flex flex-wrap justify-between gap-2">
            <div role="group" aria-label="Scheme" className="flex gap-1">
              {(["light", "dark"] as const).map((scheme) => (
                <Button
                  key={scheme}
                  size="small"
                  variant={theme.scheme === scheme ? "primary" : "quiet"}
                  aria-pressed={theme.scheme === scheme}
                  onClick={() => update({ ...theme, scheme })}
                >
                  {scheme === "light" ? "Light" : "Dark"}
                </Button>
              ))}
            </div>
            <div role="group" aria-label="Colour controls" className="flex gap-1">
              {["Simple", "Advanced"].map((name) => (
                <Button
                  key={name}
                  size="small"
                  variant={advanced === (name === "Advanced") ? "default" : "quiet"}
                  aria-pressed={advanced === (name === "Advanced")}
                  onClick={() => {
                    clear();
                    expand(name === "Advanced");
                  }}
                >
                  {name}
                </Button>
              ))}
            </div>
          </div>
          {switching && <p className="text-small">Changing scheme saves a copy.</p>}
          {advanced ? (
            <>
              <Input
                type="search"
                aria-label="Filter colours"
                placeholder="Filter colours by name"
                value={query}
                onChange={(event) => {
                  openPicker(undefined);
                  filter(event.target.value);
                }}
              />
              {shown.every(({ roles }) => !roles.length) && <p>No matching colours</p>}
              {shown.map(
                ({ title, roles }) =>
                  roles.length > 0 && (
                    <div key={title} className="space-y-2">
                      <h3 className="text-small font-medium text-muted">{title}</h3>
                      {roles.map(field)}
                    </div>
                  ),
              )}
            </>
          ) : (
            <>
              <p className="text-small text-muted">
                Changing the background sets the surface, text and border to match.
              </p>
              {simple.map(field)}
            </>
          )}
        </div>
      </ThemePanel>
      {inspecting && <Inspector pick={pick} />}
      {highlight && <Highlights key={highlight} role={highlight} />}
      {next !== undefined && (
        <Dialog
          open
          title="Save changes to this theme?"
          description="Discarding changes restores the latest saved colours."
          onOpenChange={(open) => {
            if (!open) ask(undefined);
          }}
          showClose={false}
          footer={
            <>
              <Button onClick={() => ask(undefined)}>Keep editing</Button>
              <Button onClick={() => replace(next)}>Discard</Button>
              <Button variant="primary" disabled={bad} onClick={save}>
                Save changes
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
