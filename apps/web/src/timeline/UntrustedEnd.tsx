import { trustWhyText } from "@whaleshark/protocol";
import { useState } from "react";
import { useSource, useFromSource } from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { useSendAgain, type SendAgain } from "./send-again";

/** What to do about a turn that failed because its project is not trusted. */
export function UntrustedEnd({ id }: { id: string }) {
  const again = useSendAgain();
  return again?.end === id ? <Actions again={again} /> : null;
}

function Actions({ again }: { again: SendAgain }) {
  const source = useSource();
  const project = useFromSource((state) => state?.projects.find((row) => row.id === again.project));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (!project) return null;
  const trusted = project.trust === "trusted";
  async function press() {
    setBusy(true);
    const set = trusted ? null : await source.setProjectTrust(again.project, "trusted");
    setFailure(set && !set.ok ? set.failure.message : await again.send());
    setBusy(false);
  }
  return (
    <div className="flex flex-col gap-2 py-1">
      {!trusted && (
        <>
          <p className="font-code text-code wrap-anywhere">
            <Revealed text={project.path} />
          </p>
          <p className="text-small text-muted wrap-anywhere">{trustWhyText}</p>
        </>
      )}
      <Button variant="primary" className="self-start" disabled={busy} onClick={() => void press()}>
        {trusted ? "Send again" : "Trust and send again"}
      </Button>
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
    </div>
  );
}
