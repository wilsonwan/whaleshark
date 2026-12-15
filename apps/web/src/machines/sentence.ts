import { localMachine } from "../desktop/server";

/** The machine's name for use inside a sentence, after a word such as "on". */
export function nameInSentence({ id, name }: { id: string; name: string }): string {
  return id === localMachine ? "this computer" : name;
}
