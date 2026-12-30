import { maxHubMcpName, type McpServer } from "@whaleshark/protocol";
import { useId, useState } from "react";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { definition, withoutStartup } from "./definition";
import { Failure, HubSees, WhoMayUse } from "./OnHub";
import { type HubPlace } from "./place";
import { Review } from "./Review";

export async function moveServer(
  change: HubPlace["change"],
  hub: string,
  computer: string,
  server: McpServer,
  name: string,
  computers: string[] | null,
) {
  if (computer === hub) {
    const shared = await change(hub, "hub.mcpShare", { server: server.id, computers });
    return "message" in shared ? { error: shared.message } : { heard: true };
  }
  const added = await change(hub, "hub.mcpAdd", {
    name,
    enabled: true,
    transport: withoutStartup(definition(server).transport),
    computers,
    moved: true,
  });
  if ("message" in added) return { error: added.message };
  const heard = await change(computer, "hub.mcpMove", {
    server: server.id,
    to: added.result.server.id,
    ifUnchanged: definition(server),
  });
  return { heard: "result" in heard };
}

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
  const [isBusy, wait] = useState(false);
  const [failure, report] = useState("");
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

  async function move() {
    wait(true);
    const { error, heard } = await moveServer(
      place.change,
      hub.id,
      computer.id,
      server,
      name,
      computers,
    );
    wait(false);
    if (error !== undefined) return report(error);
    if (isHub) return done("Saved. Your other computers get it with their next session.");
    done(
      heard
        ? `Added on the hub. ${server.name} stays on here until the one on the hub works.`
        : `Added on the hub. Review both copies of ${server.name} before switching it off here.`,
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
          <Button variant="primary" disabled={isBusy} onClick={() => void move()}>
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
            Every session on the computers below gets it. What you chose here for folders and agents
            does not move.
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
