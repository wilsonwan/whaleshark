/** The rows of a conversation on the page, in order. They stand in groups inside its column. */

const isGroup = (element: Element) => element.hasAttribute("data-rows");

const rowIn = (
  element: Element | null | undefined,
  side: "firstElementChild" | "lastElementChild",
) => (element && isGroup(element) ? element[side] : element);

/** The first element that ends below `top`. One that is not drawn has no end. */
function firstEnd(elements: HTMLCollection, top: number) {
  let low = 0;
  let high = elements.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    let drawn = middle;
    let box = elements[drawn]!.getBoundingClientRect();
    while (box.width === 0 && box.height === 0 && ++drawn < high)
      box = elements[drawn]!.getBoundingClientRect();
    if (drawn < high && box.bottom <= top) low = drawn + 1;
    else high = middle;
  }
  return elements[low];
}

function beside(
  row: Element,
  way: "nextElementSibling" | "previousElementSibling",
  side: "firstElementChild" | "lastElementChild",
) {
  if (row[way]) return rowIn(row[way], side);
  const group = row.parentElement;
  return group && isGroup(group) ? rowIn(group[way], side) : null;
}

export const firstRow = (column: Element | null) =>
  rowIn(column?.firstElementChild, "firstElementChild");

export const lastRow = (column: Element | null) =>
  rowIn(column?.lastElementChild, "lastElementChild");

export const nextRow = (row: Element) => beside(row, "nextElementSibling", "firstElementChild");

export const previousRow = (row: Element) =>
  beside(row, "previousElementSibling", "lastElementChild");

export function* rowsOf(column: Element | null) {
  for (let row = firstRow(column); row; row = nextRow(row)) yield row;
}

/** The first row that ends below `top`, a place on the screen. */
export function rowBelow(column: Element | null, top: number) {
  const element = column ? firstEnd(column.children, top) : undefined;
  return element && isGroup(element) ? firstEnd(element.children, top) : element;
}

/** The rows that touch a part of the screen. */
export function* rowsBetween(column: Element, top: number, bottom: number) {
  let row = rowBelow(column, top);
  while (row && row.getBoundingClientRect().top < bottom) {
    yield row;
    row = nextRow(row) ?? undefined;
  }
}
