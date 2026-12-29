import { skillTextFeature, type GitTarget } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { failed, hasFeature, useConnection, useSource } from "../sessions";
import { readyFiles, type Draft } from "./drafts";
import { withNotes } from "./excerpts";
import { tooLong } from "./length";
import { replaceWord, type Word } from "./offers";

type Choice = { name: string; failure?: string };

export function useSkillText(
  field: RefObject<HTMLTextAreaElement | null>,
  draft: Draft,
  value: string,
  caret: number | null,
  target: GitTarget | null,
  agent: string | undefined,
  change: (text: string) => void,
  close: () => void,
) {
  const source = useSource();
  const connection = useConnection();
  const supported = !!agent && hasFeature(connection, skillTextFeature);
  const session = target?.session;
  const project = target?.project;
  const revision = draft.revision;
  const [choice, setChoice] = useState<Choice>();
  const pending = useRef<Choice | null>(null);

  const cancel = () => {
    pending.current = null;
    setChoice(undefined);
  };
  useLayoutEffect(() => {
    setChoice(undefined);
    return () => {
      pending.current = null;
    };
  }, [source, connection, session, project, agent, draft, revision, value, caret]);

  const read = async (name: string, word: Word) => {
    const box = field.current;
    if (!supported || !target || !box || caret === null || source.getConnection() !== connection)
      return;
    const request = { name };
    const folder = draft.project;
    pending.current = request;
    setChoice(request);
    const result = await source
      .readSkill(agent, target, name)
      .catch(() => failed<never>("Could not read this skill. Try again."));
    if (pending.current !== request) return;
    pending.current = null;
    if (
      field.current !== box ||
      source.getConnection() !== connection ||
      draft.revision !== revision ||
      draft.project !== folder ||
      box.value !== value ||
      box.selectionStart !== caret ||
      box.selectionEnd !== caret ||
      document.activeElement !== box
    ) {
      close();
      return;
    }
    if (!result.ok) return setChoice({ name, failure: result.failure.message });
    const body = result.value.text.replace(/\r\n?/gu, "\n");
    if (!body.trim()) return setChoice({ name, failure: "This skill has no instructions." });
    const next = replaceWord(value, word, body);
    const { excerpts, chips, command, spans } = draft.read();
    const failure = tooLong(next.text, withNotes(excerpts, readyFiles(chips)), command);
    if (failure) return setChoice({ name, failure });

    // Browser undo records an insertText edit to a textarea.
    if (typeof document.execCommand === "function") {
      box.setSelectionRange(word.start, word.end);
      try {
        if (document.execCommand("insertText", false, body) && box.value === next.text) {
          box.setSelectionRange(next.caret, next.caret);
          close();
          return;
        }
      } catch {
        box.setSelectionRange(caret, caret);
      }
    }
    close();
    change(next.text);
    draft.update({
      insertion: {
        original: value,
        originalSpans: spans,
        start: caret,
        end: caret,
        caret: next.caret,
        scroll: box.scrollTop,
      },
    });
  };

  return { supported, choice, cancel, read };
}
