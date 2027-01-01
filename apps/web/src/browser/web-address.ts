import {
  boundedBrowserAddress,
  browserAddress,
  validBrowserPort,
  websiteAddress,
  type SavedSettingValue,
} from "@whaleshark/protocol";

type Engine = SavedSettingValue<"browser.searchEngine">;
const engines = {
  duckduckgo: "https://duckduckgo.com/?q=%s",
  google: "https://www.google.com/search?q=%s",
  bing: "https://www.bing.com/search?q=%s",
  brave: "https://search.brave.com/search?q=%s",
  kagi: "https://kagi.com/search?q=%s",
  ecosia: "https://www.ecosia.org/search?q=%s",
};

function local(text: string) {
  if (/%(?![0-9a-f]{2})/i.test(text)) return;
  return browserAddress(text, true);
}

export function validTemplate(text: string) {
  if (
    text.length > 512 ||
    !/^https?:\/\/[^/?#]+[/?#]/i.test(text) ||
    text.split("%s").length !== 2 ||
    /^[^/]+\/\/[^/?#]*%s/.test(text)
  )
    return false;
  const probe = text.replace("%s", "search-placeholder");
  return !!(websiteAddress(probe) || local(probe)) && !!URL.parse(text)?.href.includes("%s");
}

function addressInPhrase(first: string) {
  if (/^(?:javascript|data|file|mailto|ftp|ws|wss):/i.test(first)) return true;
  if (first.slice(1).includes("@") || /^[a-z][\w+.-]*:\//i.test(first)) return true;
  const host = first.split(/[:/?#]/, 1)[0]!;
  if (/^\d+(?:\.\d+){3}$/.test(host)) return true;
  return host.includes(".") && first !== host && first !== host + ":";
}

type Destination = { text: string; url?: never } | { url: string; text?: never };

export function resolveAddress(
  input: string,
  engine: Engine,
  custom: string,
): Destination | undefined {
  const text = input.trim();
  if (!text || !boundedBrowserAddress(text) || /[\p{Cc}\p{Cs}]/u.test(text)) return;
  if (/^\d+$/.test(text))
    return text.length <= 5 && validBrowserPort(Number(text)) ? { text } : undefined;
  if (/^[+-]\d+$/.test(text)) return;
  if (local(text)) return { text };
  const explicit = /^https?:\/\//i.test(text);
  const words = text.split(/\s+/);
  const first = words[0]!;
  if (explicit || first.startsWith("[") || (first === text && /^[^/?#]*\./.test(first))) {
    const url = websiteAddress(explicit ? text : "https://" + text);
    if (url) return { url: url.href };
    return;
  }
  if (
    first.includes("\\") ||
    words.some((word) => word.includes("://") && !websiteAddress(word)) ||
    /^(?:localhost(?:[:/?#]|$)|https?\s*[:/]|\/\/)/i.test(text) ||
    (first === text ? /^[/?#]|[:@]/.test(first) : addressInPhrase(first))
  )
    return;
  const template =
    engine === "custom" ? (validTemplate(custom) ? custom : engines.duckduckgo) : engines[engine];
  const result = template.replace("%s", encodeURIComponent(text));
  if (local(result)) return { text: result };
  const url = websiteAddress(result);
  if (url) return { url: url.href };
}
