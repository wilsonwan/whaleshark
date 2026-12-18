import { Button as BaseButton } from "@base-ui/react/button";
import { ChevronRight } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { SettingsGroup, SettingsPageBody } from "../settings/SettingsGroup";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { findLicences, licenceKey, licenceLabels, type Licence, type LicenceList } from "./list";

export function LicencesPage() {
  return <LoadedLicences>{(list) => <Licences list={list} />}</LoadedLicences>;
}

/** The text of Whaleshark's own licence. */
export function OwnLicencePage() {
  return (
    <LoadedLicences>{({ own }) => <LicenceText name="Whaleshark" text={own} />}</LoadedLicences>
  );
}

function LoadedLicences({ children }: { children: (list: LicenceList) => ReactNode }) {
  const [list, setList] = useState<LicenceList | "loading" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let left = false;
    import("./data").then(
      ({ licences }) => {
        if (!left) setList(licences);
      },
      (_error: unknown) => {
        if (!left) setList("failed");
      },
    );
    return () => {
      left = true;
    };
  }, [attempt]);
  if (list === "loading")
    return (
      <p role="status" className="px-1 text-small text-muted">
        Loading the licences…
      </p>
    );
  if (list === "failed")
    return (
      <div className="flex items-center gap-3 px-1">
        <p role="alert" className="text-small text-error">
          The licences could not be loaded.
        </p>
        <Button
          onClick={() => {
            setList("loading");
            setAttempt(attempt + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  return children(list);
}

function Licences({ list: { own, entries } }: { list: LicenceList }) {
  const [query, setQuery] = useState("");
  const shown = findLicences(entries, query);
  return (
    <SettingsPageBody>
      <SettingsGroup label="Whaleshark">
        <Entry entry={{ name: "Whaleshark", licence: "MIT", places: [], text: own }} />
      </SettingsGroup>
      <Input
        type="search"
        aria-label="Search licences"
        placeholder="Search licences…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !query || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          setQuery("");
        }}
      />
      {shown.length > 0 ? (
        <SettingsGroup
          title="Software and other work in Whaleshark"
          caption={query.trim() ? `${shown.length} of ${entries.length}` : entries.length}
        >
          <ul>
            {shown.map((entry) => (
              <li key={licenceKey(entry)}>
                <Entry entry={entry} />
              </li>
            ))}
          </ul>
        </SettingsGroup>
      ) : (
        <p role="status" className="px-1 text-small text-muted">
          No matching licences
        </p>
      )}
    </SettingsPageBody>
  );
}

function Entry({ entry }: { entry: Licence }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { name, version, licence } = entry;
  return (
    <>
      <BaseButton
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2.5 px-3.5 py-1.5 text-left hover:bg-hover"
      >
        <ChevronRight
          aria-hidden
          className={"size-3.5 shrink-0 text-muted" + (open ? " rotate-90" : "")}
        />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span className="text-ui font-medium wrap-anywhere">{name}</span>
          {version && <span className="text-small text-muted">{version}</span>}
        </span>
        <span className="flex max-w-1/2 flex-wrap items-center justify-end gap-1.5">
          <span className="text-small text-muted">{licence}</span>
          {licenceLabels(entry).map((label) => (
            <Badge key={label}>{label}</Badge>
          ))}
        </span>
      </BaseButton>
      {open && <Details id={id} entry={entry} />}
    </>
  );
}

function Details({ id, entry }: { id: string; entry: Licence }) {
  const { name, source, terms, covers, note, text } = entry;
  return (
    <div id={id} className="flex flex-col gap-2 pt-1 pr-3.5 pb-3 pl-9.5 text-small">
      {covers && <p className="text-muted wrap-anywhere">Covers {covers.join(", ")}</p>}
      {note && <p className="text-muted wrap-anywhere">{note}</p>}
      {(source || terms) && (
        <p className="flex flex-wrap gap-x-4">
          {source && <Link href={source}>Source</Link>}
          {terms && <Link href={terms}>Licence terms</Link>}
        </p>
      )}
      <LicenceText name={name} text={text} />
    </div>
  );
}

function LicenceText({ name, text }: { name: string; text: string }) {
  return (
    <pre
      role="region"
      aria-label={`Licence of ${name}`}
      tabIndex={0}
      className="max-h-96 overflow-y-auto rounded-md bg-surface p-3 font-code text-small whitespace-pre-wrap text-muted wrap-anywhere"
    >
      {text}
    </pre>
  );
}

function Link({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="text-accent underline">
      {children}
    </a>
  );
}
