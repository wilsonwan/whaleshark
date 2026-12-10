import { Autocomplete } from "@base-ui/react/autocomplete";
import { Search } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { commandMatches, commands, runCommand, type Command } from "../commands/registry";
import { closePalette, focusAfterClose, useOverlays } from "../shell/overlays";
import { DialogFrame } from "../ui/Dialog";
import { KeyHint } from "../ui/KeyHint";

interface CommandGroup {
  value: string;
  items: Command[];
}

function runFromPalette(command: Command) {
  // A command that opens another layer closes the palette as it opens. Every other command
  // runs and then the palette closes. A command no longer available does not run.
  runCommand(command);
  closePalette();
}

function Hint({ keys, children }: { keys: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <KeyHint>{keys}</KeyHint>
      {children}
    </span>
  );
}

export function CommandPalette() {
  const { palette } = useOverlays();
  const input = useRef<HTMLInputElement>(null);
  // The list is taken when the palette opens, and kept while it closes.
  const [openedFor, setOpenedFor] = useState(false);
  const [groups, setGroups] = useState<CommandGroup[]>([]);
  if (palette !== openedFor) {
    setOpenedFor(palette);
    if (palette) {
      setGroups([{ value: "Commands", items: commands.filter((command) => command.available()) }]);
    }
  }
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
        filter={(command: Command, query) => commandMatches(command, query)}
        itemToStringValue={(command: Command) => command.title}
        autoHighlight="always"
        keepHighlight
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
          <Search aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
          <Autocomplete.Input
            ref={input}
            aria-label="Search commands"
            placeholder="Search"
            className="h-full min-w-0 flex-1 bg-transparent text-ui text-primary outline-none placeholder:text-subtle"
          />
          <KeyHint>Esc</KeyHint>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          <Autocomplete.Empty className="px-2.5 py-6 text-center text-muted empty:hidden">
            No matching commands
          </Autocomplete.Empty>
          <Autocomplete.List>
            {(group: CommandGroup) => (
              <Autocomplete.Group key={group.value} items={group.items}>
                <Autocomplete.GroupLabel className="px-2.5 pt-1.5 pb-1 text-micro text-subtle uppercase">
                  {group.value}
                </Autocomplete.GroupLabel>
                <Autocomplete.Collection>
                  {(command: Command) => (
                    <Autocomplete.Item
                      key={command.id}
                      value={command}
                      onClick={() => runFromPalette(command)}
                      className="flex h-8 cursor-default items-center gap-3 rounded-md px-2.5 text-ui outline-none select-none data-highlighted:bg-hover"
                    >
                      <span className="min-w-0 flex-1 truncate">{command.title}</span>
                      {command.shortcut ? <KeyHint>{command.shortcut}</KeyHint> : null}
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
