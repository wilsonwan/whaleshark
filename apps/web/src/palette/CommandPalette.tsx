import { Autocomplete } from "@base-ui/react/autocomplete";
import { Search } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { commandMatches, commands, runCommand, type Command } from "../commands/registry";
import { composerOf, focusComposer } from "../composer/focus";
import { useSource, useSourceState } from "../sessions/data";
import { openSession } from "../sessions/open";
import { newSessionTitle } from "../sessions/SessionRow";
import { matchingSessions, type SessionMatch } from "../sessions/search";
import { closePalette, focusAfterClose, useOverlays } from "../shell/overlays";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { DialogFrame } from "../ui/Dialog";
import { KeyHint } from "../ui/KeyHint";

type PaletteItem = { kind: "command"; command: Command } | ({ kind: "session" } & SessionMatch);

interface PaletteGroup {
  value: string;
  items: PaletteItem[];
}

function itemKey(item: PaletteItem) {
  return item.kind === "command" ? `command:${item.command.id}` : `session:${item.session.id}`;
}

function itemText(item: PaletteItem) {
  return item.kind === "command" ? item.command.title : item.session.title || newSessionTitle;
}

function runFromPalette(command: Command) {
  // A command that opens another layer closes the palette as it opens. Every other command
  // runs and then the palette closes. A command no longer available does not run.
  runCommand(command);
  closePalette({ focus: command.focusAfter });
}

function Hint({ keys, children }: { keys: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <KeyHint>{keys}</KeyHint>
      {children}
    </span>
  );
}

function ItemContent({ item }: { item: PaletteItem }) {
  if (item.kind === "command") {
    return (
      <>
        <span className="min-w-0 flex-1 truncate">{item.command.title}</span>
        {item.command.shortcut ? <KeyHint>{item.command.shortcut}</KeyHint> : null}
      </>
    );
  }
  return (
    <>
      <span className={cx("min-w-0 shrink truncate", !item.session.title && "text-muted")}>
        {itemText(item)}
      </span>
      <span className="max-w-[40%] shrink-0 truncate text-meta text-subtle">{item.project}</span>
      {item.badge ? <Badge>{item.badge}</Badge> : null}
      <span className="flex-1" />
    </>
  );
}

export function CommandPalette() {
  const { palette } = useOverlays();
  const source = useSource();
  const state = useSourceState();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // The commands are taken when the palette opens, and kept while it closes.
  const [openedFor, setOpenedFor] = useState(false);
  const [available, setAvailable] = useState<Command[]>([]);
  if (palette !== openedFor) {
    setOpenedFor(palette);
    if (palette) {
      setAvailable(commands.filter((command) => command.available()));
      setQuery("");
    }
  }
  const groups: PaletteGroup[] = [];
  // Sessions show only while the field has text, above the commands.
  const sessions = query.trim() ? matchingSessions(state, query, Date.now()) : [];
  if (sessions.length > 0) {
    groups.push({
      value: "Sessions",
      items: sessions.map((match) => ({ kind: "session", ...match })),
    });
  }
  const matched = available.filter((command) => commandMatches(command, query));
  if (matched.length > 0) {
    groups.push({
      value: "Commands",
      items: matched.map((command) => ({ kind: "command", command })),
    });
  }
  const choose = (item: PaletteItem) => {
    if (item.kind === "command") {
      runFromPalette(item.command);
    } else {
      const id = item.session.id;
      openSession(source, item.session);
      // A session opened from the palette takes focus in its composer.
      focusComposer(id);
      closePalette({ focus: () => composerOf(id) });
    }
  };
  return (
    <DialogFrame
      open={palette}
      onOpenChange={(open) => {
        if (!open) closePalette();
      }}
      aria-label="Command palette"
      initialFocus={input}
      finalFocus={focusAfterClose}
      className="palette-layer overflow-hidden"
    >
      <Autocomplete.Root
        open
        inline
        items={groups}
        filter={null}
        value={query}
        onValueChange={setQuery}
        itemToStringValue={itemText}
        autoHighlight="always"
        keepHighlight
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
          <Search aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
          <Autocomplete.Input
            ref={input}
            aria-label="Search commands and sessions"
            placeholder="Search"
            className="h-full min-w-0 flex-1 bg-transparent text-ui text-primary outline-none placeholder:text-subtle"
          />
          <KeyHint>Esc</KeyHint>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          <Autocomplete.Empty className="px-2.5 py-6 text-center text-muted empty:hidden">
            No matches
          </Autocomplete.Empty>
          <Autocomplete.List>
            {(group: PaletteGroup) => (
              <Autocomplete.Group key={group.value} items={group.items}>
                <Autocomplete.GroupLabel className="px-2.5 pt-1.5 pb-1 text-micro text-subtle uppercase">
                  {group.value}
                </Autocomplete.GroupLabel>
                <Autocomplete.Collection>
                  {(item: PaletteItem) => (
                    <Autocomplete.Item
                      key={itemKey(item)}
                      value={item}
                      onClick={() => choose(item)}
                      className="flex h-8 cursor-default items-center gap-3 rounded-md px-2.5 text-ui outline-none select-none data-highlighted:bg-hover"
                    >
                      <ItemContent item={item} />
                    </Autocomplete.Item>
                  )}
                </Autocomplete.Collection>
              </Autocomplete.Group>
            )}
          </Autocomplete.List>
        </div>
        <div className="flex shrink-0 items-center gap-4 border-t border-line bg-surface px-3.5 py-2 text-small text-muted">
          <Hint keys="↑↓">Navigate</Hint>
          <Hint keys="↵">Run</Hint>
          <Hint keys="Esc">Close</Hint>
        </div>
      </Autocomplete.Root>
    </DialogFrame>
  );
}
