import { useEffect, useRef, useState } from "react";
import { errorCode, type Result } from "@whaleshark/protocol";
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
import { sinceText, showSession, SourceProvider, whenListed } from "../sessions";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Checkbox } from "../ui/Checkbox";
import { Button } from "../ui/Button";

type Listing = Result<"sessions.cli">;
type Row = Listing["conversations"][number];

export function CliDialog() {
  const { cli } = useOverlays();
  return cli ? <Conversations target={cli} /> : null;
}

function Conversations({ target }: { target: NonNullable<Overlays["cli"]> }) {
  const { source, folder } = target;
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(60);
  const [only, setOnly] = useState(false);
  const [confirm, setConfirm] = useState<Row>();
  const [trust, setTrust] = useState<{ project: string; row: Row }>();
  const [busy, setBusy] = useState(false);
  const stopWaiting = useRef<() => void>(undefined);
  useEffect(() => {
    let stopped = false;
    void source.listCli().then((result) => {
      if (stopped) return;
      if (result.ok) setListing(result.value);
      else setError(result.failure.message);
    });
    return () => {
      stopped = true;
      stopWaiting.current?.();
    };
  }, [source]);
  async function take(row: Row) {
    if (busy) return;
    if (row.active && confirm !== row) {
      setConfirm(row);
      return;
    }
    setBusy(true);
    setError("");
    const result = await source.continueCli(row.id, confirm === row);
    if (getOverlays().cli !== target) return;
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
      if (result.failure.code === errorCode.conflict) return setConfirm(row);
      setConfirm(undefined);
      setError(result.failure.message);
      if (result.failure.code === errorCode.notFound && listing)
        setListing({
          ...listing,
          conversations: listing.conversations.filter((item) => item.id !== row.id),
        });
    }
  }
  const display = (path: string) =>
    listing?.home ? (path === listing.home ? "~" : shownPath(path, listing.home)) : path;
  const query = search.trim().toLowerCase();
  const matches = listing?.conversations.filter(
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
            onDecided={() => {
              setTrust(undefined);
              void take(trust.row);
            }}
          />
        </SourceProvider>
      ) : confirm ? (
        <>
          <p className="truncate font-medium">{confirm.title}</p>
          <p>This may still be open in a terminal. Both would write to it.</p>
          <div className="flex justify-end gap-2">
            <Button disabled={busy} onClick={() => setConfirm(undefined)}>
              Back
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void take(confirm)}>
              Continue anyway
            </Button>
          </div>
        </>
      ) : (
        <>
          <Input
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
          {listing?.missing && (
            <p className="text-small text-muted">
              Some folders are missing. Their conversations are hidden.
            </p>
          )}
          {!listing && !error && <p role="status">Looking for conversations…</p>}
          {matches?.length === 0 && <p>No conversations found.</p>}
          <div className="min-h-0 overflow-y-auto">
            {matches?.slice(0, limit).map((row) => (
              <button
                key={row.id}
                disabled={busy}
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
        </>
      )}
    </Dialog>
  );
}
