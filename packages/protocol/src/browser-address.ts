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

/** Checks the syntax and literal host. The desktop also checks every resolved address before connecting. */
export function websiteAddress(text: unknown, resource = false): URL | undefined {
  if (
    typeof text !== "string" ||
    (!resource && !boundedBrowserAddress(text)) ||
    /[\s\p{Cc}\\]/u.test(text) ||
    /%(?![\da-f]{2})/i.test(text)
  )
    return;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(text)?.[1];
  if (!authority || /[@%]|:$/.test(authority)) return;
  const url = URL.parse(text);
  if (
    !url ||
    url.username ||
    url.password ||
    url.port === "0" ||
    (!resource && !boundedBrowserAddress(url.href))
  )
    return;
  const host = url.hostname.replace(/\.$/, "");
  if (host.startsWith("[")) {
    if (!/^\[[23][\da-f]{3}:/.test(host) || /^\[(?:2002:|2001:(?:0?:|db8:))/.test(host)) return;
  } else {
    if (
      host.length > 253 ||
      !host.includes(".") ||
      host.split(".").some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
      /\.(?:local|localhost|internal|lan|home|localdomain|arpa)$/i.test(host)
    )
      return;
    if (/^[\d.]+$/.test(host)) {
      if (authority.split(":")[0] !== host) return;
      const [a, b, c] = host.split(".").map(Number);
      if (
        !a ||
        a === 10 ||
        a === 127 ||
        a >= 224 ||
        (a === 100 && b! >= 64 && b! < 128) ||
        (a === 169 && b === 254) ||
        (a === 172 && b! >= 16 && b! < 32) ||
        (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113)
      )
        return;
    }
  }
  return url;
}
