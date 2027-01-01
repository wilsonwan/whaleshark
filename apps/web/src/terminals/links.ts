import type { IBufferRange, ILink, ILinkHandler, ILinkProvider, Terminal } from "@xterm/xterm";
import { maxLocatedNames } from "@whaleshark/protocol";
import { namedPieces } from "../markdown";

export interface LinkActions {
  mac: boolean;
  hint(event: MouseEvent, range: IBufferRange, address?: string, blocked?: boolean): void;
  leave: () => void;
  external(url: string): void;
  local?: (url: URL) => void;
  locate?: (names: string[]) => Promise<readonly (string | null)[]>;
  file(path: string, line?: number): void;
}

export function localPage(url: URL) {
  if (!["localhost", "localhost.", "0.0.0.0", "[::]", "[::1]", "127.0.0.1"].includes(url.hostname))
    return false;
  if (url.hostname !== "[::1]" && url.hostname !== "127.0.0.1") url.hostname = "localhost";
  return true;
}

function destination(text: string, actions: LinkActions) {
  if (!/^https?:\/\//i.test(text) || /[\s\p{Cc}\\]/u.test(text)) return;
  const url = URL.parse(text);
  if (!url || url.port === "0" || url.username || url.password) return;
  if (!localPage(url)) return () => actions.external(url.href);
  if (actions.local) return () => actions.local?.(url);
}

function pressed(event: MouseEvent, mac: boolean) {
  return event.button === 0 && (mac ? event.metaKey : event.ctrlKey);
}

export function hiddenLinks(actions: LinkActions): ILinkHandler {
  return {
    allowNonHttpProtocols: true,
    activate(event, text) {
      if (pressed(event, actions.mac)) destination(text, actions)?.();
    },
    hover(event, text, range) {
      actions.hint(event, range, text, !destination(text, actions));
    },
    leave: actions.leave,
  };
}

function logicalLine(screen: Terminal, y: number) {
  const buffer = screen.buffer.active;
  let first = y;
  while (first > 1 && buffer.getLine(first - 1)?.isWrapped && (y - first) * screen.cols < 4096)
    first--;
  let text = "";
  const cells = [];
  for (let row = first; text.length < 8192; row++) {
    const line = buffer.getLine(row - 1);
    if (!line || (row > first && !line.isWrapped)) break;
    for (let x = 0; x < screen.cols; x++) {
      const cell = line.getCell(x);
      if (!cell?.getWidth()) continue;
      const chars = cell.getChars() || " ";
      for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: row });
      text += chars;
    }
  }
  return { text, cells };
}

function linkAt(cells: IBufferRange["start"][], actions: LinkActions) {
  return (at: number, text: string, open: () => void): ILink => {
    const range = { start: cells[at]!, end: cells[at + text.length - 1]! };
    return {
      text,
      range,
      activate(event) {
        if (pressed(event, actions.mac)) open();
      },
      hover: (event) => actions.hint(event, range),
      leave: actions.leave,
    };
  };
}

function addressIn(token: string) {
  const web = /(?:^|[=([{])(https?:\/\/.+)/i.exec(token)?.[1];
  if (!web) return;
  let word = web.replace(/[.,;:!]+$/, "");
  for (const [left, right] of [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ] as const) {
    const extra = word.split(right).length - word.split(left).length;
    if (extra > 0 && word.endsWith(right.repeat(extra))) word = word.slice(0, -extra);
  }
  return word;
}

export function printedLinks(screen: Terminal, actions: LinkActions): ILinkProvider[] {
  const web: ILinkProvider = {
    provideLinks(y, done) {
      const { text, cells } = logicalLine(screen, y);
      const link = linkAt(cells, actions);
      const links: ILink[] = [];
      for (const match of text.matchAll(/[^\s"'`<>]+/g)) {
        const address = addressIn(match[0]);
        if (!address) continue;
        const open = destination(address, actions);
        if (open) links.push(link(match.index + match[0].indexOf(address), address, open));
      }
      done(links);
    },
  };
  const { locate } = actions;
  if (!locate) return [web];
  let request = 0;
  const files: ILinkProvider = {
    provideLinks(y, done) {
      const current = ++request;
      const { text, cells } = logicalLine(screen, y);
      const link = linkAt(cells, actions);
      const candidates: { name: string; found(path: string): ILink }[] = [];
      let at = 0;
      for (const { text: word, file } of namedPieces(text.trimEnd(), "terminal")) {
        const start = at;
        if (file && !word.includes("://")) {
          candidates.push({
            name: file.name,
            found: (path) => link(start, word, () => actions.file(path, file.line)),
          });
          if (candidates.length === maxLocatedNames) break;
        }
        at += word.length;
      }
      if (!candidates.length) return done([]);
      void locate(candidates.map(({ name }) => name)).then((paths) => {
        if (current !== request || logicalLine(screen, y).text !== text) return;
        done(paths.flatMap((path, i) => (path ? [candidates[i]!.found(path)] : [])));
      });
    },
  };
  return [web, files];
}
