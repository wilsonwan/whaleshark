export function readTable(text: string, separator: string) {
  const rows: string[][] = [];
  let more = false;
  let at = text.startsWith("\uFEFF") ? 1 : 0;
  while (at < text.length) {
    if (rows.length === 2000) return { rows, more: true, moreRows: true };
    const row: string[] = [];
    rows.push(row);
    for (;;) {
      const quoted = text[at] === '"';
      if (quoted) at++;
      const start = at;
      if (quoted) {
        while (at < text.length) {
          if (text[at] === '"') {
            if (text[at + 1] !== '"') break;
            at++;
          }
          at++;
        }
      }
      const end = at;
      if (quoted && at < text.length) at++;
      const suffix = at;
      while (at < text.length && text[at] !== separator && text[at] !== "\n" && text[at] !== "\r")
        at++;
      if (row.length < 100) {
        const tail = text.slice(suffix, at);
        row.push(quoted ? text.slice(start, end).replaceAll('""', '"') + tail : tail);
      } else more = true;
      if (text[at] !== separator) break;
      at++;
    }
    if (text[at] === "\r") at++;
    if (text[at] === "\n") at++;
  }
  return { rows, more, moreRows: false };
}
