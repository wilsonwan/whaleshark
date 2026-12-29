import type { ProjectSettingsSection } from "./open";

/** What came of a save: nothing, why it failed, or that the text was changed elsewhere meanwhile. */
export type SaveOutcome = undefined | { failure: string } | "stale";

/** What a field needs to save its words. It gives this again whenever one of them changes. */
export interface Given {
  /** The text that the server has. */
  text: string;
  /** The most characters. */
  limit: number;
  /** Whether nothing can be saved now, as while the computer is away. */
  isOff: boolean;
  /** The text to save. Undefined for one that cannot be meant, which gives the old one back. */
  clean: (text: string) => string | undefined;
  save: (text: string, expected: string) => Promise<SaveOutcome>;
  /** The field, while it is drawn. */
  element: () => HTMLElement | null;
}

export interface DraftState {
  /** The words that are not saved. Undefined without any. */
  written: string | undefined;
  /** What the server had when they were begun, or when they were saved last. */
  from: string;
  isSaving: boolean;
  failure: string;
  /** Whether words that cannot be meant, such as none, gave way to the old ones. */
  gaveBack: boolean;
}

export const countOf = (text: string) => Array.from(text).length;

/** The words of one field until the server has them. They stay while the field is not drawn. */
export interface Draft {
  /** What the person knows the field by. */
  label: string;
  section: ProjectSettingsSection;
  read: () => DraftState;
  given: () => Given | undefined;
  give: (given: Given) => void;
  write: (text: string) => void;
  discard: () => void;
  /** Saves the words. Resolves to whether nothing is left to save. */
  save: () => Promise<boolean>;
  /** Saves the words over those that another device wrote meanwhile. */
  saveOver: () => Promise<boolean>;
}

const none: DraftState = {
  written: undefined,
  from: "",
  isSaving: false,
  failure: "",
  gaveBack: false,
};

/** Why the words cannot be saved as they are. */
export function problemOf(draft: Draft): string | undefined {
  const { written, from, failure } = draft.read();
  const given = draft.given();
  if (written === undefined || !given) return undefined;
  const over = countOf(written) - given.limit;
  if (over > 0) return tooLong(over);
  if (from !== given.text) return "This changed on another device.";
  if (failure) return failure;
  return given.isOff ? "It cannot be saved now." : undefined;
}

export const tooLong = (over: number) =>
  `${over} ${over === 1 ? "character" : "characters"} too long`;

export interface Drafts {
  /** Whether the person is being asked about words, so that leaving these does not save them. */
  isAsking: boolean;
  /** The draft with a name, the same for as long as the dialog is open. */
  of: (name: string, about: Pick<Draft, "label" | "section">) => Draft;
  /** Those with words that are not saved. The same list for as long as it did not change. */
  unsaved: () => readonly Draft[];
  subscribe: (listener: () => void) => () => void;
}

export function createDrafts(): Drafts {
  const drafts = new Map<string, Draft>();
  const listeners = new Set<() => void>();
  let unsaved: readonly Draft[] = [];

  function tell() {
    const next = [...drafts.values()].filter((draft) => draft.read().written !== undefined);
    if (next.length !== unsaved.length || next.some((draft, index) => draft !== unsaved[index]))
      unsaved = next;
    for (const listener of listeners) listener();
  }

  function create({ label, section }: Pick<Draft, "label" | "section">): Draft {
    let state = none;
    let given: Given | undefined;
    let running: Promise<boolean> | undefined;
    const set = (next: Partial<DraftState>) => {
      state = { ...state, ...next };
      tell();
    };
    const discard = () => set({ written: undefined, failure: "" });

    async function run(sent: string, { save, ...current }: Given, text: string) {
      set({ isSaving: true, failure: "" });
      const outcome = await save(text, current.text);
      if (outcome === "stale") {
        set({ isSaving: false, failure: "This changed on another device." });
        return false;
      }
      if (outcome) {
        set({ isSaving: false, failure: outcome.failure });
        return false;
      }
      if (given) given = { ...given, text };
      const isLeft = state.written !== undefined && state.written !== sent;
      set({ isSaving: false, from: text, ...(!isLeft && { written: undefined }) });
      return !isLeft;
    }

    async function save(isOver: boolean): Promise<boolean> {
      while (running) if (!(await running) && state.failure) return false;
      const { written, from } = state;
      if (written === undefined) return true;
      if (!given || given.isOff) return false;
      const text = given.clean(written);
      if (text === undefined || text === given.text) {
        discard();
        if (text === undefined) set({ gaveBack: true });
        return true;
      }
      if (countOf(text) > given.limit || (!isOver && from !== given.text)) return false;
      if (isOver) set({ from: given.text });
      running = run(written, given, text).finally(() => {
        running = undefined;
      });
      return running;
    }

    return {
      label,
      section,
      read: () => state,
      given: () => given,
      give(next) {
        const cameBack = given?.isOff && !next.isOff;
        given = next;
        if (cameBack && state.failure) set({ failure: "" });
      },
      write(text) {
        const server = given?.text ?? "";
        const from = state.written === undefined ? server : state.from;
        if (text === server) set({ ...none });
        else set({ written: text, from, failure: "", gaveBack: false });
      },
      discard,
      save: () => save(false),
      saveOver: () => save(true),
    };
  }

  return {
    isAsking: false,
    of(name, about) {
      let draft = drafts.get(name);
      if (!draft) drafts.set(name, (draft = create(about)));
      return draft;
    },
    unsaved: () => unsaved,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
