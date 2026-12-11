/** The text cut to at most `limit` UTF-16 units and a mark that it was cut, never inside a pair. */
export function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const end = text.charCodeAt(limit - 1);
  const keep = end >= 0xd800 && end <= 0xdbff ? limit - 1 : limit;
  return `${text.slice(0, keep)}…`;
}
