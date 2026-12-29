import { nameReader, type NamedThreads } from "@whaleshark/protocol";
import type { StateCore, StateInline, Token } from "markdown-it";

interface Named {
  read: ReturnType<typeof nameReader>;
  ids: ReadonlyMap<string, string>;
  lines: readonly string[];
  /** The first line of what is read, by the list that gets its tokens. */
  starts: Map<readonly Token[], number>;
}

/** What the parser needs to find the threads that a text names. */
export function namedIn(text: string, names: NamedThreads): Named {
  return {
    read: nameReader(names.map(({ name }) => name)),
    ids: new Map(names.map(({ id, name }) => [name, id])),
    lines: text.split(/\r\n?|\n/),
    starts: new Map(),
  };
}

export function notePlaces({ tokens, env }: StateCore) {
  const named = (env as { named?: Named }).named;
  if (!named) return;
  for (const { map, children } of tokens) if (map && children) named.starts.set(children, map[0]);
}

function isQuoted({ lines, starts }: Named, { src, pos, tokens }: StateInline): boolean {
  const start = starts.get(tokens);
  if (start === undefined) return false;
  const before = src.slice(0, pos).split("\n").length - 1;
  return /^ {0,3}>/u.test(lines[start + before] ?? "");
}

/** Reads "@" with the name of a thread, as the server does when it is not in code or a quote. */
export function namedThread(state: StateInline, silent: boolean) {
  const named = (state.env as { named?: Named }).named;
  if (!named || state.linkLevel > 0) return false;
  const name = named.read(state.src, state.pos);
  if (name === undefined || state.pos + 1 + name.length > state.posMax || isQuoted(named, state))
    return false;
  if (!silent) {
    const token = state.push("named_thread", "", 0);
    token.content = name;
    token.info = named.ids.get(name)!;
  }
  state.pos += 1 + name.length;
  return true;
}
