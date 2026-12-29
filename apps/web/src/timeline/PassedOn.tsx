import type { Forwarded } from "@whaleshark/protocol";
import { Revealed } from "../ui/Revealed";
import { DisclosureButton, useDisclosure } from "./Disclosure";

/** Below words of the person that the coordinator of a project gave to one of its threads. */
export function PassedOn({ forwarded: { note } }: { forwarded: Forwarded }) {
  const { open, trigger, panel } = useDisclosure();
  return (
    <div className="flex max-w-[85%] min-w-0 flex-col items-end gap-1 text-small text-muted">
      <div className="flex min-h-6 flex-wrap items-center justify-end gap-x-1.5">
        <span>Passed on from the project chat</span>
        {note !== undefined && (
          <DisclosureButton
            {...trigger}
            className="flex min-h-6 items-center gap-1 rounded-mark px-1.5"
          >
            The coordinator added
          </DisclosureButton>
        )}
      </div>
      {note !== undefined && (
        <div
          {...panel}
          className="max-w-full rounded-card border border-line px-3.5 py-2.5 text-primary"
        >
          {open && (
            <p className="whitespace-pre-wrap wrap-anywhere">
              <Revealed text={note} controls />
            </p>
          )}
        </div>
      )}
    </div>
  );
}
