interface Waiting {
  readonly isVisible: boolean;
  /** Looks again at which of its visuals run. */
  rankSoon(): void;
  /** Lets go of every page that runs. */
  giveWay(): void;
}

/** The conversations on the page, with whether they have a visual that should run. */
const all = new Map<Waiting, boolean>();
let holder: Waiting | undefined;

function tellOthers(one: Waiting) {
  for (const other of all.keys()) if (other !== one) other.rankSoon();
}

/** Lets only the visuals of this conversation run, until it has none to show or is left. */
export function takeTurn(one: Waiting) {
  all.set(one, true);
  if (holder === one) return;
  const before = holder;
  holder = one;
  before?.giveWay();
}

/**
 * Whether the visuals of a conversation may run. The desktop app runs those of one session at a
 * time, and ends every other page when one of another session opens. So the conversation that began
 * keeps its visuals while they are near the screen, and is not pushed out by the one beside it.
 */
export function hasTurn(one: Waiting, wants: boolean): boolean {
  all.set(one, wants);
  if (!wants) {
    if (holder === one) {
      holder = undefined;
      tellOthers(one);
    }
    return true;
  }
  const isBehind = !!holder && !holder.isVisible && one.isVisible;
  if (holder && holder !== one && all.get(holder) && !isBehind) return false;
  takeTurn(one);
  if (!one.isVisible) tellOthers(one);
  return true;
}

export function leaveTurns(one: Waiting) {
  all.delete(one);
  if (holder !== one) return;
  holder = undefined;
  tellOthers(one);
}
