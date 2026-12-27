import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { conversationHeldText, errorCode, type Result } from "@whaleshark/protocol";
import { composerOf, focusComposer } from "../composer";
import {
  closeCli,
  closeOverlaysTo,
  focusAfterClose,
  getOverlays,
  useOverlays,
  type Overlays,
} from "../shell";
import { TrustStep } from "./TrustStep";
import { shownPath } from "./git-folder-search";
import {
  connectionId,
  type SessionSource,
  sinceText,
  showSession,
  SourceProvider,
  whenListed,
} from "../sessions";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Checkbox } from "../ui/Checkbox";
import { Button } from "../ui/Button";

type Listing = Result<"sessions.cli">;
type Row = Listing["conversations"][number];

type Snapshot = { connection: number; listing: Listing };
const recent = new WeakMap<SessionSource, Snapshot>();

function withoutRow(snapshot: Snapshot, row: Row): Snapshot {
  const { listing } = snapshot;
  const conversations = listing.conversations.filter((item) =>
    row.key ? item.key !== row.key : item.id !== row.id,
  );
  return { ...snapshot, listing: { ...listing, conversations } };
}

export function CliDialog() {
  const { cli } = useOverlays();
  return cli ? <Conversations target={cli} /> : null;
}

function Conversations({ target }: { target: NonNullable<Overlays["cli"]> }) {
  const { source, folder } = target;
  const connection = connectionId(
    useSyncExternalStore(source.subscribeConnection, source.getConnection),
  );
  const [latest, setLatest] = useState(() => recent.get(source));
  const [held, setHeld] = useState<Snapshot>();
  const listing = latest?.listing;
  const rows = held?.listing.conversations ?? listing?.conversations;
  const stale = latest?.connection !== connection;
  const [attempt, retry] = useState(0);
  const scroll = useRef(0);
  const keepPlace = useCallback((list: HTMLDivElement | null) => {
    if (!list) return;
    list.scrollTop = scroll.current;
    return () => {
      scroll.current = list.scrollTop;
    };
  }, []);
  const [listError, setListError] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(60);
  const [only, setOnly] = useState(false);
  const [confirm, setConfirm] = useState<Row>();
  const [trust, setTrust] = useState<{ project: string; row: Row }>();
  const [busy, setBusy] = useState(false);
  const stopWaiting = useRef<() => void>(undefined);
  const checkSelection = useEffectEvent((fresh: Listing) => {
    const key = trust?.row.key ?? confirm?.key;
    if (key && !fresh.conversations.some((row) => row.key === key)) {
      setTrust(undefined);
      setConfirm(undefined);
      setError("This conversation is no longer available.");
    }
  });
  useEffect(() => () => stopWaiting.current?.(), [source]);
  useEffect(() => {
    setConfirm((row) => (row?.key ? row : undefined));
    setTrust((selection) => (selection?.row.key ? selection : undefined));
    if (connection === null) return;
    setListError("");
    let stopped = false;
    void source.listCli().then((result) => {
      if (stopped) return;
      if (result.ok) {
        const snapshot = { connection, listing: result.value };
        recent.set(source, snapshot);
        setLatest(snapshot);
        setHeld((previous) =>
          previous?.connection === connection ||
          previous?.listing.conversations.every((row) => row.key)
            ? previous
            : undefined,
        );
        checkSelection(result.value);
      } else {
        setTrust(undefined);
        setConfirm(undefined);
        setListError(result.failure.message);
      }
    });
    return () => {
      stopped = true;
    };
  }, [source, connection, attempt]);
  async function take(row: Row) {
    if (busy || stale) return;
    setHeld(undefined);
    const current = row.key
      ? latest?.listing.conversations.find((item) => item.key === row.key)
      : row;
    if (!current) {
      setConfirm(undefined);
      setError("This conversation is no longer available.");
      return;
    }
    setBusy(true);
    if (!confirm) setError("");
    const result = await source.continueCli(current.id, confirm === row);
    if (getOverlays().cli !== target) return;
    if (result.ok || result.failure.code === errorCode.notFound) {
      const cached = recent.get(source);
      if (cached) recent.set(source, withoutRow(cached, current));
    }
    if (result.ok) {
      stopWaiting.current = whenListed(
        source,
        result.value,
        ({ id }) => {
          if (getOverlays().cli !== target) return;
          showSession(source, id, () => focusComposer(id));
          closeOverlaysTo(() => composerOf(id));
        },
        () => {
          setBusy(false);
          setConfirm(undefined);
          setError("This session is gone.");
        },
      );
    } else {
      if (result.failure.code === errorCode.trustRequired) {
        const existing = source
          .getState()
          ?.projects.find(
            (p) => p.path === row.folder && (!source.machineId || p.machine === source.machineId),
          );
        if (existing) {
          setBusy(false);
          setTrust({ project: existing.id, row });
          return;
        }
        const added = await source.addProject(row.folder);
        setBusy(false);
        if (added.ok) setTrust({ project: added.value.id, row });
        else {
          setConfirm(undefined);
          setError(added.failure.message);
        }
        return;
      }
      setBusy(false);
      if (result.failure.code === errorCode.conflict) {
        setConfirm(row);
        if (confirm === row || result.failure.message === conversationHeldText)
          setError(result.failure.message);
        return;
      }
      setConfirm(undefined);
      setError(result.failure.message);
      if (result.failure.code === errorCode.notFound) {
        setLatest((snapshot) => snapshot && withoutRow(snapshot, current));
      }
    }
  }
  const display = (path: string) =>
    listing?.home ? (path === listing.home ? "~" : shownPath(path, listing.home)) : path;
  const query = search.trim().toLowerCase();
  const matches = rows?.filter(
    (row) =>
      (!only || folder === row.folder) &&
      [row.title, row.folder, display(row.folder), row.name].some((value) =>
        value.toLowerCase().includes(query),
      ),
  );
  return (
    <Dialog
      open
      title={trust ? "Trust this folder?" : "Continue from the command line"}
      size="large"
      finalFocus={focusAfterClose}
      onOpenChange={(open) => {
        if (!open) closeCli();
      }}
    >
      {trust ? (
        <SourceProvider source={source}>
          <TrustStep
            project={trust.project}
            disabled={stale}
            onDecided={() => {
              setTrust(undefined);
              void take(trust.row);
            }}
          />
        </SourceProvider>
      ) : confirm ? (
        <>
          <p className="truncate font-medium">{confirm.title}</p>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <p>This may still be open in a terminal. Both would write to it.</p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              disabled={busy}
              onClick={() => {
                setConfirm(undefined);
                setError("");
              }}
            >
              Back
            </Button>
            <Button variant="primary" disabled={busy || stale} onClick={() => void take(confirm)}>
              {error ? "Try again" : "Continue anyway"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <Input
            className="shrink-0"
            type="search"
            aria-label="Search conversations"
            placeholder="Search conversations"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {folder && (
            <Checkbox
              label={"Only in " + display(folder)}
              checked={only}
              onCheckedChange={setOnly}
            />
          )}
          {error && <p role="alert">{error}</p>}
          {!listing && !listError && <p role="status">Looking for conversations…</p>}
          {matches?.length === 0 && <p>No conversations found.</p>}
          <div
            className="min-h-0 overflow-y-auto"
            ref={keepPlace}
            onPointerEnter={() => setHeld(latest)}
            onPointerLeave={() => setHeld(undefined)}
          >
            {matches?.slice(0, limit).map((row) => (
              <button
                key={row.key ?? row.id}
                disabled={busy || stale}
                className="block w-full rounded-row px-3 py-2 text-left hover:bg-hover focus-visible:bg-hover"
                onClick={() => void take(row)}
              >
                <span className="block truncate font-medium">{row.title}</span>
                <span className="flex gap-2 text-small text-muted">
                  <span className="shrink-0">{row.name}</span>
                  <span className="min-w-0 flex-1 truncate" title={row.folder}>
                    {display(row.folder)}
                  </span>
                  {row.updated > 0 && <time>{sinceText(row.updated, Date.now())}</time>}
                </span>
              </button>
            ))}
            {matches && matches.length > limit && (
              <Button variant="quiet" onClick={() => setLimit(limit + 60)}>
                Show more
              </Button>
            )}
          </div>
          {listError && (
            <div className="flex items-center justify-between gap-2">
              <p role="alert">{listError}</p>
              <Button disabled={connection === null} onClick={() => retry(attempt + 1)}>
                Try again
              </Button>
            </div>
          )}
          {listing?.missing && (
            <p className="text-small text-muted">
              Some folders are missing. Their conversations are hidden.
            </p>
          )}
          {listing?.problems?.map(({ name, reason }) => (
            <p key={name} className="text-small text-muted">
              {reason === "signed-out"
                ? name + " is signed out."
                : "Could not read conversations from " + name + "."}
            </p>
          ))}
        </>
      )}
    </Dialog>
  );
}
