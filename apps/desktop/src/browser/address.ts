export const validPort = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;

export function bounded(text: unknown): text is string {
  return typeof text === "string" && text.length <= 4096 && Array.from(text).length <= 2048;
}

export function address(text: string, typed = false) {
  if (!bounded(text) || /[\s\p{Cc}\\]/u.test(text)) return;
  if (typed && /^(?:127\.0\.0\.1|\[::1\]|localhost)(?:[:/?#]|$)/i.test(text))
    text = "http://" + text;
  const match = /^(https?):\/\/(127\.0\.0\.1|\[::1\]|localhost)(?::([0-9]{1,5}))?(?=[/?#]|$)/i.exec(
    text,
  );
  if (!match || (!typed && match[2]!.toLowerCase() === "localhost")) return;
  const port =
    match[3] === undefined ? (match[1]!.toLowerCase() === "https" ? 443 : 80) : Number(match[3]);
  if (!validPort(port)) return;
  const url = URL.parse(text);
  if (!url || url.hostname !== match[2]!.toLowerCase() || url.username || url.password) return;
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  if (bounded(url.href)) return url;
}

export function destination(text: string, origin: string, socket = false) {
  if (!bounded(text)) return false;
  if (socket) {
    if (!/^wss?:\/\//.test(text)) return false;
    text = text.replace(/^ws/, "http");
  }
  return address(text)?.origin === origin;
}
