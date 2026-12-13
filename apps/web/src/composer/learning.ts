import type { WordListTerm } from "@whaleshark/protocol";
import type { DictationSource } from "../dictation/source";
import type { Fix } from "./spans";

interface Target {
  machine: string;
  session: string;
  project: string;
}

export interface Offer extends Target, Fix {
  order: number;
  preferProject: boolean;
  pending?: boolean;
  failure?: string;
}

interface Pair extends Target, Fix {
  last: number;
  offer?: Offer;
}

const lifetime = 24 * 60 * 60 * 1000;
const pairs = new Map<string, Pair>();
const listeners = new Set<() => void>();
let order = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;

export function subscribeOffers(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish() {
  clearTimeout(expiry);
  const now = Date.now();
  let earliest = Infinity;
  for (const [key, pair] of pairs) {
    if (pair.last + lifetime <= now) pairs.delete(key);
    else earliest = Math.min(earliest, pair.last + lifetime);
  }
  if (earliest !== Infinity) expiry = setTimeout(publish, earliest - now);
  for (const listener of listeners) listener();
}

export function forgetCorrections(machine?: string) {
  for (const [key, pair] of pairs)
    if (machine === undefined || pair.machine === machine) pairs.delete(key);
  publish();
}

export function nextOffer(machine: string, session: string) {
  let first: Offer | undefined;
  for (const { offer } of pairs.values()) {
    if (
      offer &&
      offer.machine === machine &&
      offer.session === session &&
      (!first || first.order > offer.order)
    )
      first = offer;
  }
  return first;
}

function keyOf(pair: Fix & { machine: string }) {
  return JSON.stringify([pair.machine, pair.heard.toLowerCase(), pair.fixed]);
}

export function updateOffer(
  offer: Offer,
  change: Partial<Pick<Offer, "pending" | "failure" | "preferProject">>,
) {
  const pair = pairs.get(keyOf(offer));
  if (pair?.offer !== offer) return;
  pair.offer = { ...offer, ...change };
  publish();
  return pair.offer;
}

export function dismissOffer(offer: Offer) {
  const key = keyOf(offer);
  if (pairs.get(key)?.offer !== offer) return;
  pairs.delete(key);
  publish();
}

export function countFixes(
  target: Target,
  fixes: Fix[],
  personal: WordListTerm[],
  project: WordListTerm[],
  sentAt = Date.now(),
) {
  if (sentAt + lifetime <= Date.now()) return;
  const terms = new Set<string>();
  const aliases = new Set<string>();
  for (const entry of [...personal, ...project]) {
    const term = entry.term.toLowerCase();
    terms.add(term);
    for (const spelling of entry.heardAs)
      aliases.add(JSON.stringify([term, spelling.toLowerCase()]));
  }
  for (const fix of fixes) {
    const heard = fix.heard.toLowerCase();
    const fixed = fix.fixed.normalize("NFC").replace(/\s+/gu, " ").toLowerCase();
    if (terms.has(heard) || aliases.has(JSON.stringify([fixed, heard]))) continue;
    const pair: Pair = { ...target, ...fix, last: sentAt };
    const key = keyOf(pair);
    const previous = pairs.get(key);
    if (previous && previous.last + lifetime > pair.last) {
      pair.offer = previous.offer ?? {
        ...target,
        ...fix,
        order: ++order,
        preferProject: project.some((entry) => entry.term.toLowerCase() === fixed),
      };
    }
    pairs.delete(key);
    pairs.set(key, pair);
    if (pairs.size > 100) {
      let oldest = pairs.values().next().value!;
      for (const candidate of pairs.values()) if (candidate.last < oldest.last) oldest = candidate;
      pairs.delete(keyOf(oldest));
    }
  }
  publish();
}

function read(source: DictationSource, project: string | null) {
  const list = source.wordList(project);
  return new Promise<WordListTerm[] | undefined>((resolve) => {
    function check() {
      const result = list.snapshot();
      if (!result) return;
      resolve(result.ok ? result.value.terms : undefined);
      stop();
    }
    const stop = list.subscribe(() => queueMicrotask(check));
    check();
  });
}

const pendingReads = new WeakMap<DictationSource, Promise<void>>();

export function learn(
  source: DictationSource,
  target: Target,
  fixes: Fix[],
  current: () => boolean,
  sentAt = Date.now(),
) {
  if (!fixes.length || !current()) return;
  const previous = pendingReads.get(source);
  const lists = Promise.all([read(source, null), read(source, target.project)]);
  // Keep successful sends in order even when the second project replies first.
  const completed = Promise.all([previous, lists]).then(([, [personal, project]]) => {
    if (personal && project && current()) countFixes(target, fixes, personal, project, sentAt);
  });
  pendingReads.set(source, completed);
}
