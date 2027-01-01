import { hideKeys, pendingAttachmentKeepMs, type Attachment } from "@whaleshark/protocol";
import type { Chip } from "./drafts";
import { draftFileOf, placeStore, type Place } from "./draft-store";

type AnswerFile = Chip & { file: Attachment };

export interface SavedAnswer {
  id: string;
  seq: number;
  version: string;
  project?: string;
  questions: string | null;
  chosen: ReadonlyArray<readonly number[]>;
  fields: readonly string[];
  prefilled?: boolean;
  files?: ReadonlyArray<readonly AnswerFile[]>;
}

const store = placeStore("whaleshark.answers.");

export const answerPlaces = store.places;

export function answerFiles(values: readonly unknown[]): AnswerFile[] {
  return values.flatMap<AnswerFile>((value) => {
    const row = value as Record<string, unknown> | null;
    const file = draftFileOf(row?.file);
    if (!file) return [];
    file.name = hideKeys(file.name);
    const since = row?.since;
    if (typeof since === "number" && since > Date.now() - pendingAttachmentKeepMs)
      return { state: "ready", file, since };
    return {
      state: "failed",
      file,
      message: "Could not restore the file. Remove this attachment and add it again.",
    };
  });
}

function answerOf(value: unknown): SavedAnswer[] {
  if (!value || typeof value !== "object") return [];
  const { id, seq, version, project, questions, chosen, fields, files, prefilled } =
    value as Record<string, unknown>;
  if (
    typeof id !== "string" ||
    typeof seq !== "number" ||
    !(questions === null || typeof questions === "string") ||
    !Array.isArray(chosen) ||
    !chosen.every((row) => Array.isArray(row) && row.every(Number.isSafeInteger)) ||
    !Array.isArray(fields) ||
    !fields.every((field) => typeof field === "string")
  )
    return [];
  return [
    {
      id,
      seq,
      version: typeof version === "string" ? version : "",
      ...(typeof project === "string" && { project }),
      questions,
      chosen: chosen as number[][],
      fields: fields as string[],
      ...(prefilled === true && { prefilled }),
      ...(questions !== null &&
        Array.isArray(files) && {
          files: files.map((row) => (Array.isArray(row) ? answerFiles(row) : [])),
        }),
    },
  ];
}

export function savedAnswers(place: Place): SavedAnswer[] {
  try {
    const raw = store.read(place);
    const rows: unknown = raw && JSON.parse(raw);
    return Array.isArray(rows) ? rows.flatMap(answerOf) : [];
  } catch {
    return [];
  }
}

export function writeAnswer(
  place: Place,
  request: Pick<SavedAnswer, "id" | "seq"> & { version?: string },
  answer?: SavedAnswer,
) {
  const rows = savedAnswers(place);
  const index = rows.findIndex(({ id, seq }) => id === request.id && seq === request.seq);
  if (request.version !== undefined && rows[index]?.version !== request.version) return false;
  if (index >= 0) rows.splice(index, 1);
  if (answer) rows.push(answer);
  try {
    store.write(place, rows.length ? JSON.stringify(rows) : null);
    return true;
  } catch {
    return false;
  }
}

export function clearAnswers(place: Place) {
  try {
    store.write(place, null);
  } catch {
    return;
  }
}
