import { maxChoiceLabelLength } from "@whaleshark/protocol";
import { fitsText, type TextCleaner } from "./clean-text.ts";
import type { FolderOffer } from "./folder-approvals.ts";
import { secretMark } from "./given-secrets.ts";

export function unchanged(text: string, clean: TextCleaner) {
  return !text.includes("[hidden]") && !text.includes(secretMark) && clean.whole(text) === text;
}

export function sessionChoice(label: string, words: string, clean: TextCleaner) {
  if (
    ![label, words].every((text) => fitsText(text, maxChoiceLabelLength) && unchanged(text, clean))
  )
    return;
  return { id: "allow-session", label, allows: true, reach: "session", words } as const;
}

/** One live agent session. Only a finished turn carries its new approvals into the next one. */
export class SessionApprovals {
  #granted = new Set<string>();
  #turn = new Set<string>();
  #folders = new Map<FolderOffer, () => boolean>();

  folderTurn() {
    const pending = this.#folders;
    return {
      current: () => pending === this.#folders,
      delivered: (folder: FolderOffer, confirmed = () => true) => pending.set(folder, confirmed),
    };
  }

  allows(key: string | undefined, folder?: FolderOffer) {
    if (key && (this.#granted.has(key) || this.#turn.has(key))) return true;
    if (!folder) return false;
    if (folder.allows()) return true;
    for (const [grant, confirmed] of this.#folders)
      if (grant.identity === folder.identity && confirmed() && grant.valid()) return folder.valid();
    return false;
  }

  /** A late delivery can only update the turn and mode that offered this choice. */
  onSuccess(key: string) {
    const turn = this.#turn;
    return () => {
      turn.add(key);
    };
  }

  finish(completed: boolean) {
    if (completed) {
      for (const key of this.#turn) this.#granted.add(key);
      for (const [folder, confirmed] of this.#folders) if (confirmed()) folder.save();
    }
    this.#folders = new Map();
    this.#turn = new Set();
  }

  clear() {
    this.#granted.clear();
    this.finish(false);
  }
}
