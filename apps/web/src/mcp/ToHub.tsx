import { maxHubMcpName, type McpServer } from "@whaleshark/protocol";
import { useId, useState } from "react";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { definition } from "./definition";
import { Failure, HubSees, WhoMayUse } from "./OnHub";
import { useHubChange, type HubPlace } from "./place";
import { Review } from "./Review";

/** Lets the other computers use a server: one of the hub's own list, or one that moves there. */
export function ToHub({
  place,
  server,
  close,
  done,
}: {
  place: HubPlace;
  server: McpServer;
  close: () => void;
  done: (notice: string) => void;
}) {
  const { isBusy, failure, send } = useHubChange(place);
  const { computer, hub, isHub, members } = place;
  const [name, setName] = useState(server.name.slice(0, maxHubMcpName));
  const [computers, setComputers] = useState<string[] | null>(null);
  const id = useId();
  const { transport } = definition(server);
  const isProgram = transport.kind === "command";
  const wanted = isProgram ? transport.secretEnv : transport.secretHeaders;
  const needs = [
    ...(wanted.length ? ["Its key does not move. Enter it again there."] : []),
    ...(transport.kind === "http" && transport.auth === "oauth"
      ? ["Your sign-in does not move. Sign in again there."]
      : []),
  ];

  async function share() {
    const answer = await send(hub.id, "hub.mcpShare", { server: server.id, computers });
    if (answer) done("Saved. Your other computers get it with their next session.");
  }

  async function move() {
    const added = await send(hub.id, "hub.mcpAdd", {
      name,
      enabled: true,
      transport,
      computers,
      moved: true,
    });
    if (!added) return;
    const to = added.server.id;
    const heard = await send(computer.id, "hub.mcpMove", { server: server.id, to });
    done(
      heard
        ? `Added on the hub. ${server.name} stays on here until the one on the hub works.`
        : `Added on the hub, but ${computer.name} did not hear of it. Switch ${server.name} off here yourself.`,
    );
  }

  return (
    <Dialog
      open
      size="large"
      title={isHub ? `Let other computers use ${server.name}?` : `Move ${server.name} to the hub?`}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button
            variant="primary"
            disabled={isBusy}
            onClick={() => void (isHub ? share() : move())}
          >
            {isHub ? "Let them use it" : "Move"}
          </Button>
        </>
      }
    >
      <Review value={definition(server)} hub={hub.name} />
      <HubSees hub={hub.name} isProgram={isProgram} />
      {!isHub && (
        <>
          {needs.map((need) => (
            <p key={need}>{need}</p>
          ))}
          <p>
            Every session on the computers below gets it. What you chose here for projects and
            agents does not move.
          </p>
          <label htmlFor={id} className="flex flex-col gap-1">
            Name on the hub
            <Input
              id={id}
              mono
              value={name}
              maxLength={maxHubMcpName}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        </>
      )}
      <WhoMayUse members={members} value={computers} disabled={isBusy} onChange={setComputers} />
      <Failure>{failure}</Failure>
    </Dialog>
  );
}
