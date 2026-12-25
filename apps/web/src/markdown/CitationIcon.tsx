import { GitHubMark } from "../ui/GitHubMark";
import {
  CircleDot,
  CirclePlay,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  Mail,
} from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import * as icons from "simple-icons";
import { useNear } from "../ui/use-near";

type ReadIcon = (host: string) => Promise<string | null>;
export const CitationIcons = createContext<ReadIcon | null>(null);

export function cachedIcons(read: ReadIcon): ReadIcon {
  const cache = new Map<string, Promise<string | null>>();
  const waiting: (() => void)[] = [];
  let running = 0;
  async function load(host: string) {
    if (running >= 4) {
      if (waiting.length >= 32) return null;
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else running++;
    try {
      return await read(host);
    } catch {
      return null;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }
  return (host) => {
    const held = cache.get(host);
    if (held) return held;
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    const answer = load(host);
    cache.set(host, answer);
    return answer;
  };
}

function Website({ host, read }: { host: string; read: ReadIcon }) {
  const { place, near } = useNear();
  const [src, setSrc] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!near || !host) return;
    let current = true;
    void read(host).then((icon) => {
      if (current) setSrc(icon);
    });
    return () => {
      current = false;
    };
  }, [host, near, read]);
  return (
    <span ref={place} aria-hidden className="relative mr-1 inline-block size-[1em] align-[-0.15em]">
      {!loaded && <Globe className="size-full" />}
      {src && (
        <img
          alt=""
          src={src}
          className="absolute inset-0 size-full object-contain"
          style={{ visibility: loaded ? "visible" : "hidden" }}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setLoaded(false);
            setSrc(null);
          }}
        />
      )}
    </span>
  );
}

const inlineIcon = "mr-1 inline-block size-[1em] align-[-0.15em]";

function GitHubIcon({ path }: { path: string }) {
  const [, owner, repo, kind, id, run] = path.split("/");
  if (owner && repo && id) {
    if (kind === "pull" && /^\d+$/.test(id))
      return <GitPullRequest aria-hidden className={inlineIcon} />;
    if (kind === "issues" && /^\d+$/.test(id))
      return <CircleDot aria-hidden className={inlineIcon} />;
    if (kind === "commit" && /^[a-f0-9]{7,64}$/i.test(id))
      return <GitCommitHorizontal aria-hidden className={inlineIcon} />;
    if (kind === "actions" && id === "runs" && run && /^\d+$/.test(run))
      return <CirclePlay aria-hidden className={inlineIcon} />;
  }
  return <GitHubMark aria-hidden className={inlineIcon} />;
}

const marks = [
  ["wikipedia.org", icons.siWikipedia],
  ["stackoverflow.com", icons.siStackoverflow],
  ["npmjs.com", icons.siNpm],
] as const;

export function CitationIcon({ href, streaming }: { href: string; streaming: boolean }) {
  const read = useContext(CitationIcons);
  if (!read) return null;
  const url = new URL(href);
  if (url.protocol === "mailto:") return <Mail aria-hidden className={inlineIcon} />;
  const { hostname } = url;
  if (url.port || url.username || url.password) return <Globe aria-hidden className={inlineIcon} />;
  if (hostname === "github.com" || hostname === "www.github.com") {
    return <GitHubIcon path={url.pathname} />;
  }
  for (const [domain, mark] of marks) {
    if (hostname === domain || hostname.endsWith("." + domain)) {
      return (
        <svg aria-hidden className={inlineIcon} viewBox="0 0 24 24" fill="currentColor">
          <path d={mark.path} />
        </svg>
      );
    }
  }
  const host = streaming ? "" : hostname;
  return <Website key={host} host={host} read={read} />;
}
