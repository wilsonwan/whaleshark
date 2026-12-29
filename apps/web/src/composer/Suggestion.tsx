import { X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { dictationMessage } from "../dictation/display";
import { useDictationSource } from "../dictation/source";
import { useSource, useFromSource } from "../sessions";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/Select";
import { dismissOffer, updateOffer, nextOffer, subscribeOffers, type Offer } from "./learning";

export function Suggestion({ machine, session }: { machine: string; session: string }) {
  const offer = useSyncExternalStore(subscribeOffers, () => nextOffer(machine, session));
  const [added, setAdded] = useState<{ name: string }>();
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(undefined), 4000);
    return () => clearTimeout(timer);
  }, [added]);
  return (
    <>
      <div role="status" className="-mt-2 self-end text-small text-muted empty:hidden">
        {added && (
          <>
            Added to <Revealed text={added.name} />
          </>
        )}
      </div>
      {offer && <Question key={offer.order} offer={offer} added={(name) => setAdded({ name })} />}
    </>
  );
}

function Question({ offer, added }: { offer: Offer; added: (list: string) => void }) {
  const { heard, fixed, preferProject, pending, failure } = offer;
  const voice = useDictationSource();
  const source = useSource();
  const project = useFromSource((state) =>
    state?.projects.find(
      (item) =>
        item.id === (source.forMachine ? offer.machine + "/" + offer.project : offer.project),
    ),
  );
  const selected = preferProject ? project : undefined;
  const caseOnly =
    heard.toLowerCase() === fixed.normalize("NFC").replace(/\s+/gu, " ").toLowerCase();
  async function accept() {
    const saving = updateOffer(offer, { pending: true });
    if (!saving) return;
    const params = { project: selected ? offer.project : null, term: fixed };
    const result = caseOnly
      ? await voice.addTerm({ ...params, heardAs: [] })
      : await voice.addHeardAs({ ...params, heardAs: heard });
    if (result.ok) {
      if (nextOffer(offer.machine, offer.session) === saving) added(selected?.name ?? "Personal");
      dismissOffer(saving);
    } else {
      updateOffer(saving, { pending: false, failure: dictationMessage(result.failure.message) });
    }
  }
  return (
    <section
      aria-label="Word list suggestion"
      className="-mt-2 flex max-w-[85%] flex-wrap items-center gap-2 self-end text-small text-muted"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          dismissOffer(offer);
        }
      }}
    >
      <div role="status" aria-live="polite" className="wrap-anywhere">
        <Revealed
          text={
            caseOnly
              ? `Add ${fixed} to the word list?`
              : `You fixed ‘${heard}’ to ‘${fixed}’ twice. Add ‘${heard}’ as a ‘heard as’ spelling of ‘${fixed}’?`
          }
        />
      </div>
      <Select
        aria-label="List"
        className="w-auto"
        disabled={pending}
        value={selected ? "project" : "personal"}
        onValueChange={(value) => updateOffer(offer, { preferProject: value === "project" })}
        items={[
          { value: "personal", label: "Personal" },
          ...(project ? [{ value: "project", label: project.name }] : []),
        ]}
      />
      {failure && (
        <span role="alert" className="wrap-anywhere text-error">
          <Revealed text={failure} />
        </span>
      )}
      <Button disabled={pending} onClick={() => void accept()}>
        {failure ? "Try again" : "Add to word list"}
      </Button>
      <IconButton icon={<X />} label="Dismiss suggestion" onClick={() => dismissOffer(offer)} />
    </section>
  );
}
