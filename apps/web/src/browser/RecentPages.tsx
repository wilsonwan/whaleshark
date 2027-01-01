import { browserAddress, websiteAddress } from "@whaleshark/protocol";
import { agoText } from "../sessions";
import { Revealed } from "../ui/Revealed";
import type { DesktopBrowser, View } from "./desktop";

interface Visit {
  url: string;
  title: string;
  at: number;
  load: number;
}

const visits = new WeakMap<DesktopBrowser, Map<string, Visit[]>>();

export function remember(browser: DesktopBrowser, session: string, view: View, forwarded: boolean) {
  if (view.agentPage || view.state !== "loaded" || !view.address) return;
  const address = view.website
    ? websiteAddress(view.address)
    : browserAddress(view.original ?? (forwarded ? "" : view.address), true);
  if (!address) return;
  const pages = visits.get(browser) ?? new Map<string, Visit[]>();
  visits.set(browser, pages);
  const before = pages.get(session) ?? [];
  const url = address.href;
  const last = before[0];
  const at = last?.url === url && last.load === view.load ? last.at : Date.now();
  pages.set(
    session,
    [
      { url, title: view.title.trim() || address.hostname, at, load: view.load },
      ...before.filter((item) => item.url !== url),
    ].slice(0, 10),
  );
}

export function RecentPages({
  browser,
  session,
  open,
}: {
  browser: DesktopBrowser;
  session: string;
  open: (url: string) => void;
}) {
  const pages = visits.get(browser)?.get(session);
  if (!pages?.length) return null;
  const now = Date.now();
  return (
    <section aria-label="Recent pages" className="mx-3 max-h-1/3 shrink-0 overflow-y-auto py-2">
      <h3 className="px-2 py-1 text-small font-medium text-muted">Recent pages</h3>
      {pages.map(({ url, title, at }) => (
        <button
          key={url}
          type="button"
          onClick={() => open(url)}
          className="block w-full rounded-row px-2 py-1 text-left hover:bg-hover focus-visible:outline-accent"
        >
          <span className="block truncate">
            <Revealed text={title} controls />
          </span>
          <span className="flex gap-2 text-small text-muted">
            <span className="truncate">
              <Revealed text={url} controls />
            </span>
            <span className="shrink-0">{agoText(at, now)}</span>
          </span>
        </button>
      ))}
    </section>
  );
}
