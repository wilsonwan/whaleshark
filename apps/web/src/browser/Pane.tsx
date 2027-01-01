import { browserAddress, websiteAddress } from "@whaleshark/protocol";
import { RecentPages, remember } from "./RecentPages";
import { forwardAddress } from "./forward-address";
import { resolveAddress } from "./web-address";
import { useSavedSetting } from "../saved-settings";
import { Find } from "./Find";
import { useShowsDark } from "../theme";
import { PageSize } from "./PageSize";
import { ArrowLeft, ArrowRight, RotateCw, ExternalLink, X, PanelTopOpen } from "lucide-react";
import { useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { browserKeys } from "../commands";
import { commandBindings, nativeCommand } from "../commands/native";
import { eventKey, matchesShortcut, parseShortcut, shortcutCode } from "../commands/shortcuts";
import { placeNative } from "../shell/place-native";
import { overlayOpen } from "../shell/overlays";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import { usePoint } from "./Point";
import { useBrowserMarks } from "./marks";
import { useSource, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { endCommandPage } from "./command-pages";
import { selectPage, useSelectedPage } from "./AgentPage";
import { useFollowedCommand } from "./useFollowedCommand";
import { ServerList, useDiscovery } from "./ServerList";
import { forwardingNotice, messages, type DesktopBrowser, type View, type Target } from "./desktop";

const browserBindings = browserKeys.map(({ keys, action }) => {
  const combo = parseShortcut(keys);
  return {
    ...combo,
    code: shortcutCode(combo.key),
    release: action === "address" || action === "find",
    commandF: action === "find",
  };
});

export function Pane({
  current,
  browser,
  target,
  negotiated,
  actions,
  problem,
  connection,
  sample,
  forwarded,
  children,
}: {
  current: Session;
  browser: DesktopBrowser;
  target: Target;
  negotiated: boolean;
  actions: boolean;
  problem: string | null;
  connection: number | null;
  sample: boolean;
  /** Whether a port needs forwarding before the browser can reach it. */
  forwarded: boolean;
  children: (onOpen: () => void) => ReactNode;
}) {
  const { machine, session, route } = target;
  const { agent } = current;
  const pane = browser.pane;
  const description = useId();
  const source = useSource();
  const owner = source.forMachine?.(machine) ?? source;
  useListAgentsWhenShown(owner, session);
  const { list } = useAgentList(owner);
  const input = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const [finding, setFinding] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const [personal, setPersonal] = useState<View>();
  const [pages, setPages] = useState<View[]>([]);
  const selected = useSelectedPage();
  const marks = useBrowserMarks(current.id);
  const notes = [...(marks?.keys() ?? [])].filter(
    (id) => id !== undefined && !pages.some((page) => page.agentPage === id),
  );
  const selectedPage = pages.find((page) => page.agentPage === selected);
  const note = selected && !selectedPage ? marks?.get(selected) : undefined;
  const pageId = note || selectedPage ? selected : undefined;
  const onAgent = !!pageId;
  const view = onAgent ? selectedPage : personal;
  const agentPage = pages.find((page) => page.sharing === "starting" || page.sharing === "shared");
  const agentUsing = !!agentPage && view === agentPage;
  const recording = agentPage?.filming ? agentPage : personal?.filming ? personal : undefined;
  const [edit, setEdit] = useState<string>();
  const [remembered, setRemembered] = useState("");
  const [engine] = useSavedSetting("browser.searchEngine");
  const [custom] = useSavedSetting("browser.searchUrl");
  const websites = !!pane?.website;
  const forwarding = useRef<AbortController | undefined>(undefined);
  const last = view?.original ?? view?.attempted ?? (onAgent ? "" : remembered);
  const [shortcuts] = useSavedSetting("keyboard.shortcuts");
  const [invalid, setInvalid] = useState(false);
  const attempt = useRef(0);
  const active = view && ["loading", "loaded", "blocked"].includes(view.state) ? view : undefined;
  const ready = !!active?.address && active.state !== "loading" && !problem;
  const pointing = usePoint(current, ready ? pane : undefined, view, pageId);
  const size = pointing.size;
  const marking = !!pointing.stage;
  const address = view?.address ?? note?.address ?? "";
  const shown = view?.state === "loading" ? last || address : (view?.original ?? (address || last));
  const written = onAgent ? shown : (edit ?? shown);
  const retryable = !active || (active.state === "blocked" && !address && !!active.attempted);
  const again =
    !onAgent && !!last && !!view && view.state !== "empty" && retryable && !!connection && !problem;
  const on = view?.sharing === "starting" || view?.sharing === "shared";
  const reason = agentPage
    ? "Stop the agent’s access to its page before sharing yours."
    : problem
      ? "Sharing needs a live session and connection."
      : !pane || (!negotiated && !sample)
        ? "Browser sharing is unavailable on this connection."
        : list.status === "loading"
          ? "Checking agent support…"
          : list.status === "failed"
            ? "Could not check agent support."
            : !list.agents.some((a) => a.id === agent && a.tools)
              ? "This session’s agent cannot take tools."
              : !ready || view?.state !== "loaded"
                ? "Load a dev server to share it."
                : null;
  const sharing =
    view?.sharing === "starting"
      ? "Starting sharing…"
      : view?.sharing === "shared"
        ? view.actions
          ? "Shared with agent · read and control"
          : "Shared with agent · read only"
        : view?.sharing === "failed"
          ? "Could not start sharing. Try again."
          : view?.sharing === "stopped"
            ? "Sharing stopped."
            : null;
  function focus() {
    input.current?.focus();
    input.current?.select();
  }
  function closeFind() {
    setFinding(false);
    if (active) pane?.control(active, "focus");
  }
  const escape = useEffectEvent(() => (finding ? closeFind() : focus()));
  function run(index: number, v?: View) {
    const action = browserKeys[index]?.action;
    if (action === "address") focus();
    else if (action === "find") {
      if (!ready || !v?.find || !pane?.find) return;
      setFinding(true);
      findInput.current?.focus();
      findInput.current?.select();
    } else if (action === "reload" && again) void submit(last, !!view?.original);
    else if (action && v && v.state !== "loading") pane?.control(v, action);
  }
  const runShortcut = useEffectEvent(run);
  function invalidateAttempt() {
    attempt.current++;
    forwarding.current?.abort();
    forwarding.current = undefined;
  }
  const empty =
    websites && !onAgent && (!view || view.state === "empty") && !problem && !!connection;
  const [statusReceived, setStatusReceived] = useState(false);
  const focusOnOpen = useEffectEvent(() => {
    if (empty && !overlayOpen()) focus();
  });
  useLayoutEffect(() => {
    if (statusReceived) focusOnOpen();
  }, [statusReceived]);
  useLayoutEffect(() => {
    setPages([]);
    if (!pane) return;
    const app = commandBindings("browser");
    const registered = [...app, ...browserBindings];
    const receive = (event: View) => {
      if (event.shortcut === undefined) {
        if (event.agentPage) {
          setPages((before) => {
            const others = before.filter((page) => page.agentPage !== event.agentPage);
            if (event.state === "empty") return others;
            return [...others, event].sort((a, b) => a.view - b.view);
          });
          return;
        }
        if (pane.website) remember(browser, current.id, event, forwarded);
        setPersonal(event);
        if (event.state === "empty" && pane.website) setRemembered("");
        else if (event.address && event.state !== "loading")
          setRemembered(event.original ?? event.address);
        setInvalid(false);
        return;
      }
      if (overlayOpen()) return;
      if (event.shortcut === "escape") escape();
      else if (event.shortcut >= app.length) runShortcut(event.shortcut - app.length, event);
      else {
        const combo = registered[event.shortcut];
        if (combo) nativeCommand(combo, body.current);
      }
    };
    const off = pane.watch({ machine, session, route }, registered, receive, false, () => {
      if (pane.website) setStatusReceived(true);
    });
    const offAgent = sample
      ? undefined
      : pane.watch({ machine, session, route }, undefined, receive, true);
    return () => {
      invalidateAttempt();
      offAgent?.();
      off();
    };
  }, [machine, session, route, pane, shortcuts, sample, browser, current.id, forwarded]);
  const app = useShowsDark() ? "dark" : "light";
  useLayoutEffect(() => {
    const preview = active?.preview;
    if (active && preview && active.scheme !== (preview.scheme === "app" ? app : preview.scheme))
      pane?.preview(active, preview, app);
  }, [active, app, pane]);
  const viewId = active?.view,
    load = active?.load;
  useLayoutEffect(() => setFinding(false), [viewId, load, ready]);
  const placeView = useEffectEvent(() => {
    if (marking || !pane || !body.current || !active || !ready) return;
    return placeNative(body.current, (rect) => pane.place(active, rect));
  });
  useLayoutEffect(() => placeView(), [pane, viewId, load, ready, marking]);
  async function submit(text: string, original = false) {
    if (onAgent || !connection || !pane || problem) return;
    if (!text && websites) return;
    invalidateAttempt();
    const n = attempt.current;
    const destination = websites ? resolveAddress(text, engine, custom) : { text, url: undefined };
    let ok = false;
    if (destination?.url && pane.website) {
      ok = await pane.website(target, connection, destination.url);
    } else if (destination?.text) {
      const local = destination.text;
      if (!forwarded || !websites || (!original && local === text))
        ok = (await pane.load(target, connection, local)) === true;
      if (!ok && forwarded && websites && n === attempt.current) {
        const address = browserAddress(
          /^\d+$/.test(local) ? "http://localhost:" + local : local,
          true,
        );
        if (address) {
          const controller = new AbortController();
          forwarding.current = controller;
          const listener = await forwardAddress(
            browser,
            target,
            connection,
            address,
            controller.signal,
          );
          if (listener && n === attempt.current)
            ok = (await pane.load(target, connection, listener)) === true;
        }
      }
    }
    if (n !== attempt.current) return;
    setInvalid(!ok);
    if (!ok) return;
    endCommandPage(current.id);
    setEdit(undefined);
    setRemembered(text);
  }
  const ports = children(() => {
    selectPage();
    invalidateAttempt();
    endCommandPage(current.id);
    setEdit(undefined);
    setInvalid(false);
  });
  function status() {
    if (problem) return connection ? null : messages.offline;
    if (sample) return "Sample browser. No navigation or network access.";
    if (!pane) return messages.unavailable;
    if (empty) return null;
    if (view?.state === "offline") return messages.empty;
    if (websites && !onAgent) {
      if (view?.state === "failed" && view.refused) return "The server refused the connection.";
      if (view?.state === "timeout") return "The connection timed out.";
      if (view?.website && view.state === "failed") return "Could not load this website.";
      if (view?.website && view.state === "blocked")
        return "Navigation to this address was blocked.";
    }
    return messages[view?.state ?? "empty"];
  }
  const command = useFollowedCommand(current, target, connection, focus);
  const followed = onAgent ? undefined : command;
  const servers =
    useDiscovery().supported && !problem && !!pane && !onAgent && !followed && !active;
  const says =
    followed?.words ?? (note || (view?.preview && view.state === "loaded") ? null : status());
  const stopAgent = agentPage && (
    <Button
      size="small"
      aria-label="Stop agent access"
      onClick={() => pane?.share(agentPage, null)}
    >
      Stop
    </Button>
  );
  function tab(id: string | undefined, label: string) {
    const pressed = pageId === id;
    return (
      <Button
        key={id}
        size="small"
        aria-pressed={pressed}
        variant={pressed ? "default" : "quiet"}
        onClick={() => selectPage(id)}
      >
        {label}
      </Button>
    );
  }
  return (
    <div
      data-browser-pane=""
      className="flex min-h-0 flex-1 flex-col bg-sheet"
      onKeyDown={(event) => {
        if (overlayOpen() || !event.currentTarget.contains(event.target as Node)) return;
        const inBar = bar.current?.contains(event.target as Node);
        if (finding && inBar && event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          closeFind();
          return;
        }
        if (!onAgent && event.key === "Escape" && event.target === input.current) {
          event.preventDefault();
          event.stopPropagation();
          invalidateAttempt();
          setEdit(undefined);
          setInvalid(false);
          return;
        }
        if (event.defaultPrevented) return;
        const index =
          event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.shiftKey &&
          eventKey(event) === "f"
            ? browserKeys.findIndex(({ action }) => action === "find")
            : browserKeys.findIndex(({ keys }) => matchesShortcut(event, keys));
        if (index < 0) return;
        if (
          browserKeys[index]?.action === "find" &&
          (!inBar || !ready || !active?.find || !pane?.find || event.nativeEvent.isComposing)
        )
          return;
        event.preventDefault();
        if (!event.repeat) run(index, active);
      }}
    >
      <div ref={bar} className="shrink-0 border-b border-line px-2 pb-2">
        {(pages.length > 0 || notes.length > 0) && (
          <div
            role="group"
            aria-label="Browser pages"
            className="flex flex-wrap items-center gap-1 py-1"
          >
            {tab(undefined, "Your page")}
            {pages.map((page, index) =>
              tab(
                page.agentPage,
                page === agentPage || pages.length === 1
                  ? "Agent page"
                  : "Stopped page " + (index + 1),
              ),
            )}
            {notes.map((id, index) =>
              tab(id, notes.length === 1 ? "Picture note" : "Picture note " + (index + 1)),
            )}
            {!agentUsing && stopAgent}
          </div>
        )}
        <div className="flex items-center gap-1">
          <IconButton
            label="Back"
            icon={<ArrowLeft />}
            disabled={!ready || !view?.back}
            onClick={() => run(0, view)}
          />
          <IconButton
            label="Forward"
            icon={<ArrowRight />}
            disabled={!ready || !view?.forward}
            onClick={() => run(1, view)}
          />
          <IconButton
            label="Reload"
            icon={<RotateCw />}
            disabled={!ready && !again}
            onClick={() => run(2, view)}
          />
          <form
            className="flex min-w-0 flex-1 items-center"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(written.trim(), !!view?.original && edit === undefined);
            }}
          >
            <Input
              ref={input}
              mono
              aria-label="Browser address"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                websites && !onAgent
                  ? "Web address, search words or port"
                  : forwarded
                    ? "Forwarded port or URL"
                    : "Loopback port or URL"
              }
              disabled={!pane || !!problem || !connection}
              readOnly={onAgent}
              value={written}
              aria-invalid={!onAgent && invalid}
              onChange={(e) => {
                invalidateAttempt();
                setEdit(e.target.value);
                setInvalid(false);
              }}
            />
            {websites && !onAgent && (
              <IconButton
                type="button"
                label="Open in system browser"
                icon={<ExternalLink />}
                disabled={!view?.website || !ready || !websiteAddress(address)}
                onClick={() => window.open(address, "_blank", "noopener,noreferrer")}
              />
            )}
          </form>
          {pane && active?.preview && (
            <PageSize
              key={active.view}
              preview={active.preview}
              scale={active.scale}
              change={(next) => pane.preview(active, next, app)}
            />
          )}
          {pointing.button}
          <IconButton
            label="Focus browser"
            icon={<PanelTopOpen />}
            disabled={!ready || marking}
            onClick={() => active && pane?.control(active, "focus")}
          />
          <IconButton
            label={onAgent ? "Close agent page" : "Close browser"}
            icon={<X />}
            disabled={!active}
            onClick={() => {
              invalidateAttempt();
              if (active) pane?.control(active, "dismiss");
              if (onAgent) {
                selectPage();
                return;
              }
              endCommandPage(current.id);
              setEdit(undefined);
              setRemembered("");
              focus();
            }}
          />
        </div>
        {finding && ready && active?.find && pane?.find && (
          <Find input={findInput} find={pane.find} view={active} close={closeFind} />
        )}
        <div className="flex min-h-7 items-center justify-between gap-2">
          {note ? (
            <p role="status" className="text-muted">
              The page closed. You can still finish this note.
            </p>
          ) : onAgent ? (
            <div className="flex flex-wrap items-center gap-1">
              <p role="status" className={agentUsing ? "text-accent" : "text-muted"}>
                {agentUsing
                  ? "The agent opened this page and is using it."
                  : "The agent opened this page. Its access has stopped."}
              </p>
              {agentUsing && stopAgent}
            </div>
          ) : view?.website ? null : (
            <Switch
              label="Share with agent"
              checked={on}
              disabled={!on && !!reason}
              aria-describedby={description}
              onCheckedChange={(checked) => {
                if (view && (!checked || !reason))
                  pane?.share(view, checked ? agent : null, checked && actions);
              }}
            />
          )}
          <div className="flex items-center gap-1 text-error">
            <p role="status" className="flex items-center gap-1.5">
              {recording && (
                <>
                  <span aria-hidden className="size-2 rounded-full bg-error" />
                  {recording === view
                    ? "Recording"
                    : recording.agentPage
                      ? "Recording agent page"
                      : "Recording your page"}
                </>
              )}
            </p>
            {recording && (
              <Button
                variant="quiet"
                size="small"
                aria-label="Stop recording"
                onClick={() => pane?.control(recording, "stopFilm")}
              >
                Stop
              </Button>
            )}
          </div>
        </div>
        {view?.agentPage && forwarded && (
          <p className="text-small text-muted">
            This page uses a forwarded port. {forwardingNotice}
          </p>
        )}
        {!onAgent && !view?.website && (
          <div id={description} className="text-small text-muted">
            {(on ? view.actions : actions) ? (
              <>
                <p>
                  Let this session's agent read and use the page on this dev server. It can submit
                  forms and change data. Pages can contain private information and misleading
                  instructions.
                </p>
                <p>
                  The approval history and agent conversation can include entered text and
                  navigation addresses.
                </p>
              </>
            ) : (
              <p>
                Let this session's agent read visible text on this dev server. Pages may contain
                private information or instructions aimed at the agent.
              </p>
            )}
            {!on && reason && <p>{reason}</p>}
          </div>
        )}
        {!onAgent && !view?.website && (
          <p
            aria-live="polite"
            className={view?.sharing === "shared" ? "text-accent" : "text-muted"}
          >
            {sharing}
          </p>
        )}
        {address && (
          <div
            aria-label="Current address"
            className="overflow-x-auto whitespace-nowrap font-code text-small"
          >
            <Revealed controls text={address} />
          </div>
        )}
        {view?.title && (
          <div className="truncate text-muted">
            <Revealed controls text={view.title} />
          </div>
        )}
        {(!invalid || onAgent) && (says || followed) && (
          <p role="status" className={followed?.failed ? "text-error" : "text-muted"}>
            {says}
          </p>
        )}
        {followed?.buttons}
        {pointing.error}
        {!onAgent && invalid && (
          <p role="alert" className="text-error">
            {websites
              ? "Cannot open this address. Check the address or port and try again."
              : messages.blocked}
          </p>
        )}
      </div>
      {(empty || (websites && again)) && !followed && (
        <RecentPages
          browser={browser}
          session={current.id}
          open={(url) => void submit(url, true)}
        />
      )}
      {servers && (
        <div className="mx-3 max-h-1/2 shrink-0 overflow-y-auto">
          <ServerList
            session={current}
            onOpened={() => {
              invalidateAttempt();
              setEdit(undefined);
              setInvalid(false);
              focus();
            }}
          />
        </div>
      )}
      {(active || note || (websites && again)) && forwarded ? (
        <details className="max-h-1/2 overflow-auto">
          <summary className="cursor-pointer px-3">Forwarded ports</summary>
          {ports}
        </details>
      ) : (
        ports
      )}
      <div ref={body} className="mx-2 mb-2 min-h-0 flex-1">
        {size && marking ? (
          <div className="[container-type:size] flex size-full items-center justify-center">
            <div
              style={{
                width: `min(${size.width}px, 100cqw, 100cqh * ${size.width / size.height})`,
                aspectRatio: `${size.width} / ${size.height}`,
              }}
            >
              {pointing.stage}
            </div>
          </div>
        ) : (
          pointing.stage
        )}
      </div>
    </div>
  );
}
