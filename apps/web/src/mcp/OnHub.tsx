import { hubMcpPrefix, type McpServer } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { agoText, splitId, useMinuteClock, type Agent, type Project } from "../sessions";
import { SettingsGroup } from "../settings";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/classes";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { hubRows, useHubChange, type HubPlace, type HubRow } from "./place";
import { Text } from "./Review";
import type { Directory } from "./source";
import { UpdateOf } from "../connection";

const listed = (names: readonly string[]) => new Intl.ListFormat("en-GB").format(names);

const statusWords: Record<string, { state: string; action: string }> = {
  "needs-secret": { state: "Needs a key", action: "Add the key" },
  "needs-sign-in": { state: "Signed out", action: "Sign in" },
};

export function Failure({ children }: { children: string }) {
  return children ? (
    <p role="alert" className="text-small text-error wrap-anywhere">
      <Text value={children} />
    </p>
  ) : null;
}

/** What a person has to know before a server runs on the hub. */
export function HubSees({ hub, isProgram }: { hub: string; isProgram: boolean }) {
  return (
    <>
      <p>
        The hub, {hub}, sees what agents send to this server and what it returns. Its key and its
        sign-in stay on {hub}.
      </p>
      {isProgram && <p>The program runs on {hub} with the rights of your account there.</p>}
    </>
  );
}

/** Which of the computers that joined may use a server. Null stands for every one. */
export function WhoMayUse({
  members,
  value,
  disabled = false,
  onChange,
}: {
  members: HubPlace["members"];
  value: readonly string[] | null;
  disabled?: boolean;
  onChange: (next: string[] | null) => void;
}) {
  return (
    <div role="group" aria-label="Computers that can use it" className="flex flex-col gap-2">
      <strong>Computers that can use it</strong>
      <SegmentedControl
        className="self-start"
        aria-label="Which computers can use it"
        options={[
          { value: "every", label: "Every computer" },
          { value: "chosen", label: "Chosen ones" },
        ]}
        disabled={disabled}
        value={value === null ? "every" : "chosen"}
        onValueChange={(next) => {
          if ((next === "every") === (value === null)) return;
          onChange(next === "every" ? null : members.map(({ id }) => id));
        }}
      />
      <p className="text-muted">
        {value === null
          ? "Every computer that uses the hub, also one that joins later."
          : "A computer that joins later cannot use it until you choose it here."}
      </p>
      {value !== null &&
        members.map(({ id, name }) => (
          <Checkbox
            key={id}
            label={name}
            checked={value.includes(id)}
            disabled={disabled}
            onCheckedChange={(on) =>
              onChange(on ? [...value, id] : value.filter((one) => one !== id))
            }
          />
        ))}
    </div>
  );
}

function LastUsed({ place, row }: { place: HubPlace; row: HubRow }) {
  const now = useMinuteClock();
  if (!row.shared) return null;
  const { uses } = row.shared;
  return (
    <div role="group" aria-label="Last used" className="flex flex-col gap-1">
      <strong>Last used</strong>
      {uses.length ? (
        uses.map(({ computer, at }) => (
          <p key={computer}>
            {place.nameOf(computer)} · {agoText(at, now)}
          </p>
        ))
      ) : (
        <p className="text-muted">Not yet</p>
      )}
    </div>
  );
}

/** Who may use a server of the hub, and who did. A change counts at once. */
export function Sharing({ place, row }: { place: HubPlace; row: HubRow }) {
  const { isBusy, failure, send } = useHubChange(place);
  if (!row.shared) return null;
  return (
    <>
      <WhoMayUse
        members={place.members}
        value={row.shared.computers}
        disabled={isBusy}
        onChange={(computers) =>
          void send(place.hub.id, "hub.mcpShare", { server: row.id, computers })
        }
      />
      <Failure>{failure}</Failure>
      <LastUsed place={place} row={row} />
    </>
  );
}

function LeaveOut({
  place,
  row,
  projects,
  agents,
}: {
  place: HubPlace;
  row: HubRow;
  projects: readonly Project[];
  agents: readonly Agent[];
}) {
  const { isBusy, failure, send } = useHubChange(place);
  const out = place.here?.out.filter(({ server, scope }) => {
    return server === row.id && scope !== "computer";
  });
  function choice(scope: "project" | "agent", id: string, name: string) {
    const isOut = out?.some((one) => one.scope === scope && one.id === id) ?? false;
    return (
      <div key={scope + id} className="flex flex-wrap items-center justify-between gap-2">
        <Text value={name} />
        <SegmentedControl
          aria-label={`${hubMcpPrefix}${row.name} for ${scope} ${name}`}
          options={[
            { value: "default", label: "Default" },
            { value: "off", label: "Off" },
          ]}
          disabled={isBusy}
          value={isOut ? "off" : "default"}
          onValueChange={(next) => {
            if ((next === "off") === isOut) return;
            void send(place.computer.id, "hub.mcpLeaveOut", {
              server: row.id,
              scope,
              id,
              out: !isOut,
            });
          }}
        />
      </div>
    );
  }
  return (
    <details>
      <summary className="cursor-pointer">
        Choose by folder or agent{out?.length ? ` · ${out.length} chosen` : ""}
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        <strong>Folders</strong>
        {projects.map(({ id, name }) => choice("project", splitId(id)?.id ?? id, name))}
        <strong>Agents</strong>
        {agents
          .filter(({ capabilities }) => capabilities.relayedServers)
          .map(({ id, name }) => choice("agent", id, name))}
        <Failure>{failure}</Failure>
      </div>
    </details>
  );
}

function OnHubRow({
  place,
  row,
  projects,
  agents,
}: {
  place: HubPlace;
  row: HubRow;
  projects: readonly Project[];
  agents: readonly Agent[];
}) {
  const { isBusy, failure, send } = useHubChange(place);
  const [isExpanded, expand] = useState(false);
  const details = useId();
  const { computer, hub, here } = place;
  const name = hubMcpPrefix + row.name;
  const isOut =
    here?.out.some(({ server, scope }) => server === row.id && scope === "computer") ?? false;
  const wanting = statusWords[row.status];
  const last = row.shared?.uses.find((use) => use.computer === computer.id);
  const now = useMinuteClock();
  const { connection } = hub;
  const show = (label: string, variant: "primary" | "default") =>
    connection !== undefined && (
      <Button
        variant={variant}
        aria-label={`${label} on ${hub.name} for ${row.name}`}
        onClick={() => {
          const button = document.getElementById(`shared-mcp-${row.id}`);
          button?.focus();
          if (button?.getAttribute("aria-expanded") === "false") button.click();
        }}
      >
        {label} on {hub.name}
      </Button>
    );
  const notes: ReactNode[] = [
    row.isTaken &&
      `Agents do not get it here, because a server of ${computer.name} itself has or had the name ${name}. Give it another name on ${hub.name} to use it here.`,
    row.isOff && `It is switched off on ${hub.name}.`,
  ].filter(Boolean);
  return (
    <div role="group" aria-label={name} className="flex flex-col wrap-anywhere">
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 px-3.5 py-1.5">
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls={details}
          className="flex min-h-9 min-w-40 flex-1 items-center gap-2 text-left"
          onClick={() => expand(!isExpanded)}
        >
          <ChevronRight
            aria-hidden
            className={cx(
              "size-4 shrink-0 text-muted transition-transform",
              isExpanded && "rotate-90",
            )}
          />
          <span className="flex min-w-0 flex-col">
            <span className="text-ui">{name}</span>
            <span className="text-small text-muted">
              Runs on {hub.name}
              {last && ` · Last used here ${agoText(last.at, now)}`}
            </span>
          </span>
        </button>
        <div className="flex items-center gap-3">
          {wanting && (
            <>
              <span className="text-ui text-appr-badge-fg">{wanting.state}</span>
              {show(wanting.action, "primary")}
            </>
          )}
          <Switch
            aria-label={`Use ${name} on ${computer.name}`}
            checked={!isOut}
            disabled={isBusy}
            onCheckedChange={(on) =>
              void send(computer.id, "hub.mcpLeaveOut", {
                server: row.id,
                scope: "computer",
                out: !on,
              })
            }
          />
        </div>
      </div>
      {notes.map((note, index) => (
        <p key={index} className="pr-3.5 pb-2 pl-9.5 text-small">
          {note}
        </p>
      ))}
      {failure && (
        <div className="pr-3.5 pb-2 pl-9.5">
          <Failure>{failure}</Failure>
        </div>
      )}
      {isExpanded && (
        <div id={details} className="flex flex-col gap-3 pr-3.5 pb-3.5 pl-9.5 text-small">
          <LeaveOut place={place} row={row} projects={projects} agents={agents} />
          <Sharing place={place} row={row} />
          <div>{show("Open", "default")}</div>
        </div>
      )}
    </div>
  );
}

/** The servers of the hub, on a computer that joined it. */
export function HubServers({
  place,
  directory,
  projects,
  agents,
}: {
  place: HubPlace;
  directory: Directory;
  projects: readonly Project[];
  agents: readonly Agent[];
}) {
  const rows = hubRows(place, directory);
  const { here, problem, outdated } = place;
  const message = outdated === place.computer.id ? problem : here?.message;
  return (
    <SettingsGroup
      title={`Use on ${place.computer.name}`}
      caption={`Run on ${place.hub.name}`}
      note={
        message ? (
          <div className="flex flex-col gap-1.5 text-small wrap-anywhere">
            <p>{message}</p>
            {outdated === undefined ? null : <UpdateOf computer={outdated} />}
          </div>
        ) : undefined
      }
    >
      {rows.length ? (
        rows.map((row) => (
          <OnHubRow key={row.id} place={place} row={row} projects={projects} agents={agents} />
        ))
      ) : (
        <p className="px-3.5 py-1.5 text-muted">
          No servers on the hub for {place.computer.name} yet.
        </p>
      )}
    </SettingsGroup>
  );
}

/** How a server of the hub's own list stands with the other computers. */
export function SharedFromHere({
  place,
  server,
  share,
}: {
  place: HubPlace;
  server: McpServer;
  share: () => void;
}) {
  const { isBusy, failure, send } = useHubChange(place);
  const { hub } = place;
  if (!hub.shared) return null;
  const shared = hub.shared.find((one) => one.server === server.id);
  if (!shared)
    return (
      <div>
        <Button aria-label={`Let other computers use ${server.name}`} onClick={share}>
          Let other computers use it
        </Button>
      </div>
    );
  const { id, name, status, enabled } = server;
  return (
    <>
      {!enabled && <p>No other computer gets it while it is not offered to every session here.</p>}
      <Sharing
        place={place}
        row={{ id, name, status, isOff: !enabled, isTaken: false, shared, server }}
      />
      <div>
        <Button
          aria-label={`Use ${name} only on ${hub.name}`}
          disabled={isBusy}
          onClick={() => void send(hub.id, "hub.mcpKeep", { server: id })}
        >
          Only for {hub.name} again
        </Button>
      </div>
      <Failure>{failure}</Failure>
    </>
  );
}

/** Says that a server of this computer moved to the hub, or is about to. */
export function MovedLine({
  place,
  server,
  remove,
}: {
  place: HubPlace;
  server: McpServer;
  remove: () => void;
}) {
  const { isBusy, failure, send } = useHubChange(place);
  const moved = place.here?.moved.find((one) => one.server === server.id);
  if (!moved) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pr-3.5 pb-2 pl-9.5 text-small">
      <p className="min-w-52 flex-1">
        {moved.done
          ? "Off here, because it runs on the hub now. Remove it when you no longer need it here."
          : "It moves to the hub. It stays on here until the one on the hub works."}
      </p>
      {moved.done ? (
        <Button size="small" aria-label={`Remove ${server.name} here`} onClick={remove}>
          Remove
        </Button>
      ) : (
        <Button
          size="small"
          aria-label={`Do not move ${server.name}`}
          disabled={isBusy}
          onClick={() =>
            void send(place.computer.id, "hub.mcpMove", { server: server.id, to: null })
          }
        >
          Do not move
        </Button>
      )}
      <Failure>{failure}</Failure>
    </div>
  );
}

/** The servers that ran here for the other computers before another hub was chosen. */
export function RanForOthers({
  names,
  computer,
  isHub,
  dismiss,
}: {
  names: readonly string[];
  computer: string;
  isHub: boolean;
  dismiss: () => Promise<string | undefined>;
}) {
  const [failure, setFailure] = useState("");
  if (!names.length) return null;
  const are = names.length === 1 ? "is" : "are";
  const them = names.length === 1 ? "it" : "them";
  return (
    <div role="status" className="flex flex-wrap items-center gap-2">
      <p className="min-w-52 flex-1 text-small">
        {listed(names)} ran on the hub for your other computers and {are} only for {computer} now.{" "}
        {isHub
          ? `Open ${them} here to let the others use ${them} again.`
          : `Set ${them} up on the new hub if the others need ${them}.`}
      </p>
      <Button onClick={() => void dismiss().then((message) => setFailure(message ?? ""))}>
        OK
      </Button>
      <Failure>{failure}</Failure>
    </div>
  );
}
