import { ChevronDown, RotateCw } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { Page } from "@whaleshark/protocol";
import { plainText } from "../git/paths";
import { inSentence, useNoticeMachine } from "../machines/name";
import { useConnection, useSource } from "../sessions/data";
import type { Outcome } from "../sessions/project-actions";
import { placeNative } from "../shell/place-native";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { removedMessage } from "./PageCard";
import type { PageTab, PageTabs } from "./tabs";

interface Props {
  book: PageTabs;
  tab: PageTab;
}

function PagesMenu({ book }: { book: PageTabs }) {
  const source = useSource();
  const [list, setList] = useState<Outcome<Page[]> | null>(null);
  const serial = useRef(0);
  return (
    <Menu
      align="end"
      trigger={<Button icon={<ChevronDown />}>Pages</Button>}
      onOpenChange={(open) => {
        const request = ++serial.current;
        setList(null);
        if (open)
          void source.listPages(book.session).then((next) => {
            if (serial.current === request) setList(next);
          });
      }}
    >
      {list?.ok ? (
        <div className="max-h-(--available-height) overflow-y-auto">
          {list.value.map((page) => (
            <MenuItem
              key={page.id}
              disabled={page.removed}
              aria-label={plainText(page.title)}
              onClick={() => book.show({ page: page.id, title: page.title, removed: page.removed })}
            >
              <Revealed text={page.title} />
            </MenuItem>
          ))}
        </div>
      ) : (
        <MenuItem disabled>{list ? plainText(list.failure.message) : "Loading…"}</MenuItem>
      )}
    </Menu>
  );
}

function PageBody({ book, tab }: Props) {
  const connection = useConnection();
  const machine = useNoticeMachine(connection.source === "server" ? connection.state : undefined);
  const { status } = tab;
  if (!book.desktop) return "Pages show in the desktop app.";
  switch (status.state) {
    case "ready":
      return null;
    case "idle":
    case "evicted":
    case "loading":
      return "Loading…";
    case "removed":
      return removedMessage;
    case "unsafe":
      return "Pages cannot be shown safely by this build.";
    case "offline":
      return "Not connected to " + plainText(inSentence(machine.name)) + ".";
    case "blocked":
      return "This page tried to open another address and was stopped.";
    case "stopped":
      return "This page stopped.";
    case "unresponsive":
      return (
        <>
          This page is not responding.<Button onClick={() => book.close(tab)}>Close</Button>
        </>
      );
    case "error":
      if (status.code === "page_removed") return removedMessage;
      if (status.code === "unknown_method") return "Update the server to show pages.";
      return (
        <>
          <span className="break-words">{plainText(status.message)}</span>
          <Button onClick={() => book.load(tab)}>Try again</Button>
        </>
      );
  }
}

export function PagePanel({ book, tab }: Props) {
  const body = useRef<HTMLDivElement>(null);
  const { key, status } = tab;
  const desktop = book.desktop;
  useLayoutEffect(() => {
    if (status.state === "idle") book.load(tab);
  }, [book, tab, status]);
  useLayoutEffect(() => {
    const element = body.current;
    if (!desktop || !key || !element || status.state !== "ready") return;
    return placeNative(element, (rect) => desktop.place(key, rect));
  }, [desktop, key, status]);
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-3 pb-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">
            <Revealed text={tab.title} />
          </div>
          <div className="text-small text-muted">Page from agent</div>
        </div>
        <Button
          data-focus-page=""
          disabled={status.state !== "ready"}
          onClick={() => key && desktop?.focus(key)}
        >
          Focus page
        </Button>
        <IconButton label="Reload" icon={<RotateCw />} onClick={() => book.load(tab)} />
        <PagesMenu book={book} />
      </div>
      <div
        ref={body}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto text-center text-muted"
      >
        <PageBody book={book} tab={tab} />
      </div>
    </>
  );
}
