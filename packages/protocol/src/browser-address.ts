export const validBrowserPort = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;

export function boundedBrowserAddress(text: unknown): text is string {
  return typeof text === "string" && text.length <= 4096 && Array.from(text).length <= 2048;
}

export function browserAddress(text: string, typed = false) {
  if (!boundedBrowserAddress(text) || /[\s\p{Cc}\\]/u.test(text)) return;
  if (typed && /^(?:127\.0\.0\.1|\[::1\]|localhost)(?:[:/?#]|$)/i.test(text))
    text = "http://" + text;
  const match = /^(https?):\/\/(127\.0\.0\.1|\[::1\]|localhost)(?::([0-9]{1,5}))?(?=[/?#]|$)/i.exec(
    text,
  );
  if (!match || (!typed && match[2]!.toLowerCase() === "localhost")) return;
  const port =
    match[3] === undefined ? (match[1]!.toLowerCase() === "https" ? 443 : 80) : Number(match[3]);
  if (!validBrowserPort(port)) return;
  const url = URL.parse(text);
  if (!url || url.hostname !== match[2]!.toLowerCase() || url.username || url.password) return;
  if (boundedBrowserAddress(url.href)) return url;
}
