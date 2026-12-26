import type { StateBlock, StateInline } from "markdown-it";

const shellPath = /^(?:[A-Za-z_]\w*|\{[^{}\s]+\})(?:[/:@][^\s$]*|[=-])?$/;
const variableOrPrice = /^(?:[A-Za-z_]\w+|\{[^{}\s]+\}|\d+(?:[.,]\d+)?)(?:\s[^\\^+=]*)?$/;

export function inlineFormula(state: StateInline, silent: boolean) {
  const { src, pos, posMax } = state;
  if (!state.env.formulas) return false;
  const dollar = src[pos] === "$";
  if (dollar) {
    if (src[pos - 1] === "$" || /[\s$]/.test(src[pos + 1] ?? " ")) return false;
  } else if (!src.startsWith("\\(", pos)) {
    if (!src.startsWith("\\[", pos) && !src.startsWith("\\]", pos)) return false;
    if (!silent) state.pending += src.slice(pos, pos + 2);
    state.pos += 2;
    return true;
  }
  const start = pos + (dollar ? 1 : 2);
  const close = dollar ? "$" : "\\)";
  let i = start;
  for (; i < posMax; i++) {
    if (src[i] === "\n" || src[i] === "`" || src.startsWith("\\(", i)) break;
    if (src.startsWith(close, i)) {
      if (dollar && (/\s/.test(src[i - 1]!) || /[\d$]/.test(src[i + 1] ?? ""))) break;
      const body = src.slice(start, i);
      if (!body.trim()) break;
      if (dollar && shellPath.test(body) && /[A-Za-z_{]/.test(src[i + 1] ?? "")) break;
      state.pos = i + close.length;
      if (!silent) {
        state.env.hasFormula = true;
        state.push("formula", "", 0).content = src.slice(pos, state.pos);
      }
      return true;
    }
    if (src[i] === "\\" && src[i + 1] !== "\n") i++;
  }
  if (
    i >= posMax &&
    state.env.streaming &&
    (!dollar || !variableOrPrice.test(src.slice(start, posMax)))
  ) {
    if (!silent) state.pending += src.slice(pos, posMax);
    state.pos = posMax;
    return true;
  }
  if (dollar) return false;
  if (!silent) state.pending += "\\(";
  state.pos = start;
  return true;
}

function insideCodeSpan(state: StateBlock, first: number, end: number) {
  const from = state.bMarks[state.line]!;
  if (!state.src.slice(from, first).includes("`")) return false;
  let line = state.line;
  while (line < end && !state.isEmpty(line)) line++;
  const text = state.src.slice(from, state.eMarks[line - 1]);
  const inline = new state.md.inline.State(text, state.md, {}, []);
  const offset = first - from;
  while (inline.pos < offset && inline.pos < text.length) {
    const tick = text[inline.pos] === "`";
    state.md.inline.skipToken(inline);
    if (tick && inline.pos > offset) return true;
  }
  return false;
}

export function displayFormula(state: StateBlock, start: number, end: number, silent: boolean) {
  if (!state.env.formulas || state.sCount[start]! - state.blkIndent >= 4) return false;
  const first = state.bMarks[start]! + state.tShift[start]!;
  const open = state.src.slice(first, first + 2);
  if (open !== "$$" && open !== "\\[") return false;
  if (silent && insideCodeSpan(state, first, end)) return false;
  const close = open === "$$" ? "$$" : "\\]";
  for (let line = start; line < end; line++) {
    if (state.isEmpty(line)) continue;
    if (state.sCount[line]! < state.blkIndent) return false;
    const text = state.src
      .slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]!)
      .trimEnd();
    if (text.includes("`") || text.startsWith("~~~")) return false;
    if (line !== start && open !== close && text.startsWith(open)) return false;
    let at = line === start ? 2 : 0;
    while (at < text.length && !text.startsWith(close, at)) {
      at += text[at] === "\\" ? 2 : 1;
    }
    if (at >= text.length) continue;
    if (at + 2 !== text.length) return false;
    const value = state.getLines(start, line + 1, state.blkIndent, false).trim();
    if (!value.slice(2, -2).trim()) return false;
    if (!silent) {
      state.env.hasFormula = true;
      state.push("display_formula", "", 0).content = value;
      state.line = line + 1;
    }
    return true;
  }
  if (!state.env.streaming) return false;
  if (!silent) {
    state.push("unfinished_formula", "", 0).content = state.getLines(
      start,
      end,
      state.blkIndent,
      false,
    );
    state.line = end;
  }
  return true;
}
