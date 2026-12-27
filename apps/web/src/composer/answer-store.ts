import { placeStore, type Place } from "./draft-store";

export interface SavedAnswer {
  id: string;
  seq: number;
  version: string;
  project?: string;
  questions: string | null;
  chosen: ReadonlyArray<readonly number[]>;
  fields: readonly string[];
}

const store = placeStore("whaleshark.answers.");

export const answerPlaces = store.places;

function answerOf(value: unknown): SavedAnswer[] {
  if (!value || typeof value !== "object") return [];
  const { id, seq, version, project, questions, chosen, fields } = value as Record<string, unknown>;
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
