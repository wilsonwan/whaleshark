import { useEffect, useState } from "react";
import { openAgentSettings } from "../agents/open";
import { offers } from "../agents/setup";
import { SignInButton } from "../agents/SignInButton";
import { listAgents, useAgentList } from "../new-session/agents";
import { useSource } from "../sessions";
import { Button } from "../ui/Button";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import { useSendAgain } from "./send-again";
import { useSessionAgent } from "./session-agent";

function OwnWords({ words }: { words: string }) {
  const { open, trigger, panel } = useDisclosure();
  return (
    <>
      <DisclosureButton
        {...trigger}
        className="-mx-1.5 flex min-h-7 w-fit items-center gap-1.5 rounded-row px-1.5 text-small text-muted"
      >
        Details
      </DisclosureButton>
      <p {...panel} className="text-small whitespace-pre-wrap text-muted wrap-anywhere">
        {open ? words : null}
      </p>
    </>
  );
}

function Actions({ send }: { send: () => Promise<string | null> }) {
  const source = useSource();
  const session = useSessionAgent();
  const { list } = useAgentList(source);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => listAgents(source, true, true), [source]);
  const agent =
    list.status === "listed" ? list.agents.find(({ id }) => id === session?.id) : undefined;
  const signedIn = agent?.state === "ready" && !agent.signInUnknown;
  async function press() {
    setSending(true);
    setFailure(await send());
    setSending(false);
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 py-1">
        {agent && !signedIn && offers(agent).signIn && <SignInButton agent={agent} primary />}
        {session && agent && !signedIn && !offers(agent).signIn && (
          <Button onClick={() => openAgentSettings(session.id, source.machineId)}>
            Open {session.name} in Settings
          </Button>
        )}
        <Button
          variant={signedIn ? "primary" : "default"}
          disabled={sending}
          onClick={() => void press()}
        >
          Send again
        </Button>
      </div>
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
    </>
  );
}

/** Why a turn failed when no one is signed in to its agent, and what to do about it. */
export function SignedOutEnd({
  id,
  error,
  words,
}: {
  id: string;
  error: string;
  words: string | null;
}) {
  const again = useSendAgain();
  return (
    <>
      <p className="text-small whitespace-pre-wrap text-muted wrap-anywhere">{error}</p>
      {again?.end === id && <Actions send={again.send} />}
      {words && <OwnWords words={words} />}
    </>
  );
}
