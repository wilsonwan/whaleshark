export const rowAttribute = "data-thread";

/** The controls of a row in the list of threads, each beside the others. */
export type RowControl = "tick" | "row" | "menu";

/** The thread whose row holds an element, and which of its controls that is. */
export function threadAt(element: EventTarget | null) {
  if (!(element instanceof Element)) return undefined;
  const id = element.closest<HTMLElement>("[data-thread-row]")?.dataset.threadRow;
  if (id === undefined) return undefined;
  const { control } = element.closest<HTMLElement>("[data-control]")?.dataset ?? {};
  return { id, control: (control ?? "row") as RowControl };
}
