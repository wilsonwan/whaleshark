import { useLayoutEffect, useState } from "react";
import { CopyButton } from "../ui/Command";
import { useGuestLinks } from "./context";
import type { Made } from "./links";

/** A link that was just made. The server cannot give it again. */
export function MadeLink({
  made: { hub, id, address, name },
  isInList = false,
}: {
  made: Made;
  isInList?: boolean;
}) {
  const links = useGuestLinks();
  const [ended, setEnded] = useState(false);
  useLayoutEffect(() => {
    if (!links) return;
    const check = () => {
      const state = links.picture().computers.get(hub)?.state;
      if (state && (!state.on || !state.links.some((link) => link.id === id))) setEnded(true);
    };
    check();
    return links.subscribe(check);
  }, [links, hub, id]);
  if (ended) return <p role="status">This link has ended.</p>;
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
