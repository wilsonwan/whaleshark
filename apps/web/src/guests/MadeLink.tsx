import { CopyButton } from "../ui/Command";
import type { Made } from "./links";

/** A link that was just made. The server cannot give it again. */
export function MadeLink({
  made: { address, name },
  isInList = false,
}: {
  made: Made;
  isInList?: boolean;
}) {
  return (
    <div role="group" aria-label={`Link for ${name}`} className="flex flex-col gap-2">
      <code
        data-made-link=""
        className="rounded-card bg-fill px-3.5 py-2.5 font-code text-code select-all wrap-anywhere"
      >
        {address}
      </code>
      <CopyButton text={address}>Copy</CopyButton>
      <p className="text-small text-muted">
        It is shown only now, and works in the first browser that opens it. If it gets lost, press{" "}
        {isInList ? "" : "the eye at the top of the session and choose "}New link
        {isInList ? " again" : ""}.
      </p>
    </div>
  );
}
