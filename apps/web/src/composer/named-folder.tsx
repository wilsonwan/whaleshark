import { Folder } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { localMachine, type Desktop } from "../desktop";
import { useMachineName, useSessionMachine } from "../machines";
import type { FolderDialog } from "../projects";
import { useSource } from "../sessions";
import { MenuItem } from "../ui/Menu";
import { micBusy } from "./dictate";
import type { Draft } from "./drafts";
import { withNotes } from "./excerpts";
import { tooLong } from "./length";
import { mention } from "./offers";

export const useMenuText = "Use + to name a folder on the computer.";
export const oneFolderText = "Drop one folder at a time, without files.";
export const unreadPathText = "The folder path could not be read.";
export const folderTooLongText = "The message would be too long with this folder in it.";

export interface FolderPlace {
  /** Shows the folders of the computer. */
  Dialog: typeof FolderDialog;
  /** Where the folders are shown from. Home when it gives nothing. */
  start: () => string | undefined;
  /** Why no folder can be named now. */
  refusal?: string | undefined;
}

/** The text with the folder in place of the part from `start` to `end`, and where the caret goes. */
export function withFolder(text: string, start: number, end: number, path: string) {
  const before = text.slice(0, start);
  const head = before + (/\S$/u.test(before) ? " " : "") + mention(path);
  return { text: head + text.slice(end).replace(/^ /u, ""), caret: head.length };
}

interface FolderBox {
  drop: (files: FileList, desktop: Desktop) => void;
}

const boxes = new Map<Element, FolderBox>();

/** The box in the nearest conversation, or the box itself for a direct drop elsewhere. */
export function folderBoxAt(target: EventTarget | null) {
  if (!(target instanceof Node)) return;
  const at = target instanceof Element ? target : target.parentElement;
  const conversation = at?.closest("[data-conversation]");
  for (const [element, box] of boxes) {
    const matches = conversation
      ? element.closest("[data-conversation]") === conversation
      : element.contains(target);
    if (matches) return box;
  }
}

interface Writing {
  draft: Draft;
  value: string;
  onChange: (next: string, chips: undefined, start: number) => void;
  /** Where the caret goes with the next change of the text. */
  caret: RefObject<number | undefined>;
  place: FolderPlace;
  readOnly: boolean;
  offline: string | undefined;
  closeList: () => void;
}

/** Names a folder on the computer in the message, chosen in a list or dropped on the box. */
export function useNamedFolder(field: RefObject<HTMLTextAreaElement | null>, writing: Writing) {
  const source = useSource();
  const machine = useSessionMachine();
  const name = useMachineName() ?? "another computer";
  const box = useRef<HTMLDivElement>(null);
  const wasUsed = useRef(false);
  const [dialog, setDialog] = useState<{ times: number; open: boolean; start?: string }>({
    times: 0,
    open: false,
  });
  const close = () => setDialog((shown) => ({ ...shown, open: false }));
  const latest = useRef({ ...writing, machine, name });
  useLayoutEffect(() => {
    latest.current = { ...writing, machine, name };
  });

  const { Dialog } = writing.place;

  const isBusy = () => {
    const { taking, dictation } = latest.current.draft.read();
    return latest.current.readOnly || taking !== null || micBusy(dictation);
  };

  const selection = () => {
    const element = field.current;
    const { length } = latest.current.value;
    return element && wasUsed.current
      ? { start: element.selectionStart, end: element.selectionEnd }
      : { start: length, end: length };
  };

  const write = (path: string, { start, end } = selection()) => {
    const { draft, value, onChange, caret, closeList } = latest.current;
    const { text, caret: at } = withFolder(value, start, end, path);
    const { excerpts, chips, command } = draft.read();
    const files = chips.flatMap((chip) => (chip.state === "ready" ? [chip.file] : []));
    if (tooLong(text, withNotes(excerpts, files), command)) {
      draft.update({ failure: folderTooLongText });
      return;
    }
    closeList();
    if (field.current) {
      if (text === value) field.current.setSelectionRange(at, at);
      else caret.current = at;
    }
    onChange(text, undefined, start);
  };

  const drop = (files: FileList, desktop: Desktop) => {
    const { draft, value, machine, name, place, offline } = latest.current;
    if (isBusy()) return;
    const refuse = (failure: string) => draft.update({ failure });
    if (!desktop.droppedPath) return refuse(useMenuText);
    if (place.refusal) return refuse(`${place.refusal}.`);
    if (machine !== localMachine || desktop.localServer === false)
      return refuse(
        `This folder is on this computer, but the agent works on ${name}. Use + to name a folder there.`,
      );
    if (offline) return refuse(`${offline}. Name a folder when it is.`);
    const file = files[0];
    if (!file || files.length !== 1) return refuse(oneFolderText);
    const dropped = selection();
    void desktop
      .droppedPath(file)
      .catch(() => "")
      .then((path) => {
        if (draft.dropped || isBusy()) return;
        if (!path) return refuse(unreadPathText);
        if (field.current) {
          write(path);
          field.current.focus();
        } else if (draft.read().text === value) write(path, dropped);
      });
  };
  const dropped = useRef(drop);
  useLayoutEffect(() => {
    dropped.current = drop;
  });

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    wasUsed.current ||= document.activeElement === field.current;
    const use = (event: FocusEvent) => {
      if (event.target === field.current) wasUsed.current = true;
    };
    element.addEventListener("focusin", use);
    boxes.set(element, { drop: (...args) => dropped.current(...args) });
    return () => {
      element.removeEventListener("focusin", use);
      boxes.delete(element);
    };
  }, [field]);

  const choose = async (path: string) => {
    const listing = await source.listFolder({ path, hidden: false });
    if (!listing.ok) return listing.failure.message;
    if (field.current && !isBusy()) write(listing.value.path);
    close();
    return undefined;
  };

  return {
    box,
    item: (
      <MenuItem
        icon={<Folder />}
        disabled={!!writing.offline || writing.draft.read().taking !== null}
        refusal={writing.place.refusal}
        onClick={() => {
          const start = writing.place.start();
          setDialog(({ times }) => ({ times: times + 1, open: true, start }));
        }}
      >
        A folder on the computer
      </MenuItem>
    ),
    dialog: dialog.times > 0 && (
      <Dialog
        key={dialog.times}
        open={dialog.open}
        onClose={close}
        picker={{
          title: "Name a folder",
          parent: dialog.start,
          useField: true,
          choose: (path) => (path === undefined ? close() : choose(path)),
          focus: field,
        }}
      />
    ),
  };
}
