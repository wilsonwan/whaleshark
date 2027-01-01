import {
  type Chip,
  draftFor,
  focusComposer,
  readyFiles,
  type SavedMessage,
  uploaded,
} from "../composer";
import {
  mayHaveArrived,
  openSession,
  ready,
  showSession,
  whenListed,
  type SessionSource,
  type StartRequest,
} from "../sessions";
import { newSessionKey, remember } from "./memory";
import {
  dropRow,
  putRow,
  type RowPlace,
  settleRow,
  type Stage,
  startRow,
  type StartRow,
  startRows,
} from "./start-rows";
import {
  archivedDestination,
  automationRequest,
  automationWords,
  chooseTarget,
  giveToSession,
  goneText,
  type KeepTried,
  requestStart,
  type StartAnswer,
  sortStarted,
  withoutFetching,
} from "./start";

const uncertainReceipt =
  "It is not known whether your message arrived. Check the conversation before sending again.";
const notMarkedText = "Could not save this on the device, so nothing was sent.";

const boxOf = (origin: string) => draftFor(newSessionKey, origin);

const keptIn = ({ origin, at }: RowPlace) =>
  boxOf(origin)
    .read()
    .kept.find((row) => row.at === at);

/** Later than every message of this box that is kept or has a row, as `at` tells them apart. */
const nextAt = (origin: string) =>
  Math.max(
    boxOf(origin).nextKeptAt,
    ...startRows().flatMap((row) => (row.origin === origin ? row.at + 1 : [])),
  );

const lockOf = ({ origin, at }: RowPlace) => "whaleshark.starting." + JSON.stringify([origin, at]);

const lockManager = () => (navigator as { locks?: LockManager }).locks;

const releases = new Map<string, () => void>();

/** Tells the other windows that this one sends the message, until it is released. */
export function claim(place: RowPlace) {
  const name = lockOf(place);
  const held = new Promise<void>((resolve) => releases.set(name, resolve));
  lockManager()
    ?.request(name, () => held)
    .catch(() => {});
}

export function release(place: RowPlace) {
  const name = lockOf(place);
  releases.get(name)?.();
  releases.delete(name);
}

/**
 * Whether no window sends the message now. With `wait` it answers only once that is so. A browser
 * without locks cannot tell, and says yes.
 */
export async function isFree(place: RowPlace, wait = false): Promise<boolean> {
  const locks = lockManager();
  if (!locks) return true;
  try {
    return await locks.request(lockOf(place), { ifAvailable: !wait }, (lock) => lock !== null);
  } catch {
    return true;
  }
}

/** The message box of New session as a person sees it. */
export interface NewSessionBox {
  origin: string;
  /** Whether the text is only in the memory of the page. */
  inMemory: boolean;
  text: string;
  automation: boolean;
  choice: StartRow["choice"];
  /** Lets go of the base that came with the message, which leaves the box. */
  leave: () => void;
}

const isEmpty = ({ origin, text }: NewSessionBox) => {
  const { chips, excerpts } = boxOf(origin).read();
  return !text.trim() && !chips.length && !excerpts.length;
};

const wordsOf = ({ text, automation }: NewSessionBox) =>
  automation ? automationRequest(text.trim()) : text;

/** Moves the message out of the box into the saved ones. Null, with the reason in the box, if not. */
function takeOut(box: NewSessionBox, uncertain: boolean) {
  const draft = boxOf(box.origin);
  const { chips } = draft.read();
  const place = { origin: box.origin, at: nextAt(box.origin) };
  if (uncertain) claim(place);
  if (!draft.exchange(undefined, { words: wordsOf(box), at: place.at, uncertain })) {
    release(place);
    return null;
  }
  return leftBox(box, place, chips);
}

function leftBox(box: NewSessionBox, place: RowPlace, chips: readonly Chip[]) {
  const { choice } = box;
  box.leave();
  if (box.inMemory) remember({ draft: "" });
  return { ...place, message: keptIn(place)!, chips, ...(choice && { choice }) };
}

/**
 * Sends the message in the box and leaves the box to the next one. Null where it is not sent, with
 * the reason in the box. The promise resolves once it is known what became of it.
 */
export function startInBackground(
  box: NewSessionBox,
  source: SessionSource,
  request: StartRequest,
  computer: string,
  keepTried: KeepTried,
): Promise<Stage> | null {
  const taken = takeOut(box, true);
  if (!taken) return null;
  const row: StartRow = {
    ...taken,
    source,
    computer,
    inWorktree: !!request.worktree,
    stage: { state: "starting" },
    holds: true,
    results: 0,
  };
  putRow(row);
  return follow(row, source, request, keepTried);
}

export function fetchRetry({ stage, source }: StartRow) {
  if (stage.state !== "failed" || !stage.again || !source) return;
  const request = stage.again;
  if (archivedDestination(source, request.project)) return;
  return { stage, source, request };
}

/** Sends a message whose start only failed to fetch, without fetching. */
export function startWithoutFetching(row: StartRow, keepTried: KeepTried) {
  const retry = fetchRetry(startRow(row) ?? row);
  if (!retry) return;
  const { stage, source, request } = retry;
  claim(row);
  if (!boxOf(row.origin).settleKept(row.at, { uncertainRemoval: true })) {
    release(row);
    settleRow(row, { stage: { ...stage, reason: notMarkedText }, holds: true });
    return;
  }
  putRow({ ...(startRow(row) ?? row), stage: { state: "starting" } });
  void follow(row, source, request, keepTried);
}

async function follow(
  row: StartRow,
  source: SessionSource,
  request: StartRequest,
  keepTried: KeepTried,
): Promise<Stage> {
  const { message, chips = [] } = row;
  const save = (holds: boolean, uncertain = false) =>
    boxOf(row.origin).settleKept(
      row.at,
      holds ? { uncertainRemoval: uncertain || undefined } : null,
    );
  const settle = (stage: Stage, holds: boolean, uncertain?: boolean) => {
    save(holds, uncertain);
    settleRow(row, { stage, holds });
    release(row);
    return stage;
  };
  let answer: StartAnswer;
  try {
    answer = await requestStart(source, request, message);
  } catch {
    return settle({ state: "unsure" }, true, true);
  }
  const { outcome } = answer;
  if (outcome.outcome === "not-started") {
    const { failure } = outcome;
    if (mayHaveArrived(failure)) return settle({ state: "unsure" }, true, true);
    const again = withoutFetching(request, failure);
    return settle(
      { state: "failed", reason: failure.message, ...(again && { again }) },
      true,
      false,
    );
  }
  const started = sortStarted(
    source,
    request,
    { issue: message.issue, chips },
    answer,
    outcome,
    keepTried,
  );
  const { id, lost, saved, failure } = started;
  const waits = lost && saved;
  if (waits) save(false);

  const listed = (): Stage => {
    if (failure) {
      if (!keptIn(row)) {
        dropRow(row);
        release(row);
        return { state: "started", session: id };
      }
      const left = uploaded(readyFiles(chips), failure, chips);
      const given = giveToSession(started, request.text, left, failure);
      const session = draftFor(id, started.machine);
      const isSaved = given && (!session.savingFailed || session.pasteOmitted);
      if (given && !isSaved)
        session.update({
          text: "",
          chips: [],
          failure: failure.message + " Your first message is still in New session.",
        });
      const current = startRow(row);
      if (!isSaved && current) putRow({ ...current, chips: left });
      return settle({ state: "refused", session: id, reason: failure.message }, !isSaved);
    }
    if (!saved)
      return settle({ state: "refused", session: id, reason: uncertainReceipt }, true, true);
    return settle({ state: "started", session: id }, false);
  };

  return new Promise((resolve) => {
    let stopWaiting = () => {};
    const stopConnection = source.subscribeConnection(() => {
      if (ready(source.getConnection())) return;
      if (waits) return finish(listed);
      if (startRow(row)?.stage.state !== "starting") return;
      settle({ state: "unsure" }, true, true);
    });
    const finish = (end: () => Stage) => {
      stopWaiting();
      stopConnection();
      resolve(end());
    };
    stopWaiting = whenListed(
      source,
      id,
      () => finish(listed),
      () =>
        finish(() => {
          if (!waits) return settle({ state: "failed", reason: goneText }, true);
          dropRow(row);
          release(row);
          return { state: "failed", reason: goneText };
        }),
    );
  });
}

/** Shows the session that a message started, with the cursor in its box. */
export function openStarted(row: StartRow, source: SessionSource) {
  if (!("session" in row.stage)) return;
  const id = row.stage.session;
  const from = row.source ?? source;
  if (!row.holds) letGo(row);
  const session = from.getState()?.sessions.find((entry) => entry.id === id);
  if (session) openSession(from, session);
  else showSession(from, id);
  focusComposer(id);
}

/** Drops the row of a message that has its place elsewhere, and any copy still saved here. */
export function letGo(row: StartRow) {
  boxOf(row.origin).settleKept(row.at, null);
  dropRow(row);
}

/**
 * Puts a message back into the box it was written in, with its folder, and what stands in the box
 * into a row. The reason is in the box where that fails.
 */
export function putBack(row: StartRow, box: NewSessionBox) {
  const { message, origin } = row;
  const draft = boxOf(origin);
  draft.follow();
  const pick = keptIn(row);
  if (!pick) return dropRow(row);
  const elsewhere = box.origin !== origin;
  const leaves = (place: ReturnType<typeof leftBox>) =>
    putRow({ ...place, stage: { state: "unsent" }, holds: true, results: 0 });
  if (elsewhere && !isEmpty(box)) {
    const taken = takeOut(box, false);
    if (!taken) return;
    leaves(taken);
  }
  const there: NewSessionBox = elsewhere
    ? { ...box, origin, text: draft.read().text, choice: undefined, leave: () => {} }
    : box;
  const swaps = !isEmpty(there);
  const place = { origin, at: nextAt(origin) };
  const { chips } = draft.read();
  const text = box.automation ? automationWords(message.text) : message.text;
  const isBack = draft.exchange(pick, {
    words: swaps ? wordsOf(there) : "",
    at: place.at,
    known: message,
    back: { text: box.inMemory ? "" : text, ...(row.chips && { chips: row.chips }) },
  });
  if (isBack) {
    if (swaps) leaves(leftBox(there, place, chips));
    dropRow(row);
  }
  if (elsewhere) {
    chooseTarget(origin, message.project);
    remember({ named: true });
  }
  if (!isBack) return;
  if (box.inMemory) remember({ draft: text });
  if (message.project && !elsewhere) remember({ project: message.project });
  if (message.from || message.base) remember({ choice: row.choice });
  const focus = () => focusComposer(newSessionKey, "end");
  if (elsewhere) requestAnimationFrame(focus);
  else focus();
}

/** Removes a message for good, unless the returned function puts its row back. */
export function removeStart(row: StartRow) {
  const draft = boxOf(row.origin);
  draft.follow();
  const own = startRow(row);
  const pick = keptIn(row);
  if (pick && !draft.removeKept(pick)) return null;
  dropRow(row);
  return () => {
    if (pick && !draftFor(newSessionKey, row.origin).restoreKept(pick)) return false;
    if (own) putRow(own);
    return true;
  };
}

/** What this window or an earlier one left in the box of a computer without a row of its own. */
export function keptRow(origin: string, message: SavedMessage): StartRow {
  return {
    origin,
    at: message.at,
    message,
    stage: { state: message.uncertainRemoval ? "unsure" : "unsent" },
    holds: true,
    results: 0,
  };
}
