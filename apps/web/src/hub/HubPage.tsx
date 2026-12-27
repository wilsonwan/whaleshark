import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { GuideLink } from "../help";
import { ConnectionIcon, useMachines } from "../machines";
import { chosenOn, useSavedSetting } from "../saved-settings";
import { useMinuteClock } from "../sessions";
import {
  chooseScope,
  SameEverywhereSetting,
  settingNameMark,
  SettingsGroup,
  SettingsPageBody,
} from "../settings";
import { openSettings, useOverlays } from "../shell";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Command } from "../ui/Command";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Switch } from "../ui/Switch";
import type { NamedComputer } from "./choice";
import type { HubComputers, HubPicture } from "./computers";
import { useChosenHub, useHub, useHubPicture } from "./context";
import { HubDevices } from "./HubDevices";
import { EndsWay } from "./EndsWay";
import { Linked } from "./Linked";
import { Reaching } from "./Reaching";
import { asHub, candidates, endsWay, placesOf, throughHub, type Place } from "./words";
import { UpdateHere, UpdateOf } from "../connection";

const another = "Another computer";

export const hubPages = {
  Notices: "hub-notices",
  "Computers on the hub": "hub-computers",
  "Guest links": "hub-guests",
  Tailscale: "hub-tailscale",
  "What the hub can see": "hub-privacy",
} as const;

export function HubRow({ title, detail }: { title: keyof typeof hubPages; detail?: string }) {
  return (
    <div {...{ [settingNameMark]: title }}>
      <button
        type="button"
        aria-label={title}
        className="flex min-h-11 w-full items-center gap-3 rounded-row px-3.5 text-left text-ui hover:bg-hover"
        onClick={() => openSettings(hubPages[title])}
      >
        <span className="flex-1">{title}</span>
        {detail ? <span className="text-small text-muted">{detail}</span> : null}
        <ChevronRight aria-hidden size={16} />
      </button>
    </div>
  );
}

export function HubPage({ guests }: { guests?: ReactNode }) {
  const hub = useHub();
  return (
    <SettingsPageBody>
      {hub ? (
        <Hub hub={hub} guests={guests} />
      ) : (
        <p className="text-muted">
          This window shows sample data. It is not connected to a server.
        </p>
      )}
    </SettingsPageBody>
  );
}

function Hub({ hub, guests }: { hub: HubComputers; guests: ReactNode }) {
  const page = useOverlays().lastSettings;
  const [isShared] = useSavedSetting("sameEverywhere");
  const { computer, used, left } = useChosenHub(hub);
  const picture = useHubPicture(hub);
  const { machines } = useMachines();
  const members = computer ? picture.states.get(computer)?.members : undefined;
  const [ending, setEnding] = useState<string>();
  const [isChanging, setChanging] = useState(false);
  const [replacing, setReplacing] = useState<{ computer: string; text: string }>();
  const cleanup = (
    <>
      <McpBefore hub={hub} used={used} picture={picture} />
      <Unclean hub={hub} computer={computer} picture={picture} left={left} />
      <TurnOff hub={hub} />
    </>
  );
  if (!isShared)
    return (
      <>
        <SettingsGroup label="Shared settings">
          <Words>Your computers hear which one is the hub through your shared settings.</Words>
          <SameEverywhereSetting />
        </SettingsGroup>
        <HubDevices previewOnly />
        {cleanup}
      </>
    );
  const choose = (id: string) => {
    setChanging(false);
    void hub.choose(id);
  };
  const askToChoose = (id: string) => {
    const text = endsWay(throughHub(machines), "get there again");
    if (text === undefined) choose(id);
    else setReplacing({ computer: id, text });
  };
  return (
    <>
      {page === "hub-privacy" ? (
        <SettingsGroup title="What the hub can see">
          <details className="text-ui text-muted">
            <summary className="cursor-pointer">How this works</summary>
            <p className="text-ui text-muted">
              A hub is one of your computers that is always on. It collects the notices of the
              others, so that your phone gets them also when its app is closed and nothing is
              working. It can also lead this app to a computer that it cannot reach directly.{" "}
              <GuideLink page="docs/hub.md">More about the hub</GuideLink>
            </p>
          </details>

          <Words>The titles and short texts of notices, and which computer sent them.</Words>
          <Words>
            Where you let in devices through the hub, whoever controls it can approve a device on
            those computers.
          </Words>
          <Words>
            If you run MCP servers on the hub, the hub can see what your agents send to those
            servers and what the servers send back.
          </Words>
          <Words>
            When it leads to your computers: which device reaches which computer, when, and how much
            goes through. Never what it is, because only the two of them can read it.
          </Words>
          <Words>
            When your computers work for each other: which two are connected, when, and how much
            goes through. It cannot start, read or change anything there.
          </Words>
        </SettingsGroup>
      ) : null}
      {computer !== null && used === null ? (
        <ChosenElsewhere hub={hub} computer={computer} />
      ) : null}
      {page === "hub-computers" || (!computer && page === "hub") ? (
        <HubDevices />
      ) : page === "hub-notices" ? (
        <HubDevices previewOnly />
      ) : null}
      {used !== null ? (
        <>
          {page === "hub" || page === "hub-computers" ? (
            <Used
              hub={hub}
              computer={used}
              picture={picture}
              onChange={page !== "hub" && !isChanging ? () => setChanging(true) : undefined}
            />
          ) : null}
          {page === "hub-notices" || page === "hub-computers" ? (
            <Computers hub={hub} computer={used} picture={picture} />
          ) : null}
          {page === "hub-computers" ? (
            <>
              {picture.withMcp.has(used) ? (
                <Button onClick={() => openSettings("mcp")}>MCP servers on the hub</Button>
              ) : null}
              <Reaching hub={hub} computer={used} picture={picture} />
              <Linked hub={hub} computer={used} picture={picture} />
            </>
          ) : null}
          {page === "hub" ? (
            <>
              <div className="flex items-center gap-2 px-3.5">
                Use it in this app
                <Switch
                  aria-label="Use it in this app"
                  checked
                  onCheckedChange={() => {
                    const text = endsWay(throughHub(machines));
                    if (text) setEnding(text);
                    else hub.choice.stopUsing();
                  }}
                />
              </div>
            </>
          ) : null}
          {page === "hub-guests" || page === "hub-tailscale" ? guests : null}
        </>
      ) : null}
      {page === "hub" && computer ? (
        <>
          <HubRow title="Notices" detail={members ? `${members.length + 1} sources` : "Checking"} />
          <HubRow
            title="Computers on the hub"
            detail={members ? `${members.length} joined` : "Checking"}
          />
          {used ? (
            guests
          ) : (
            <>
              <HubRow title="Guest links" detail="Off here" />
              <HubRow title="Tailscale" detail="Off here" />
            </>
          )}
        </>
      ) : null}
      {page === "hub" ? <HubRow title="What the hub can see" /> : null}
      {computer === null || ((!used || isChanging) && page === "hub-computers") ? (
        <Candidates
          chosen={computer}
          picture={picture}
          onChoose={askToChoose}
          onCancel={isChanging ? () => setChanging(false) : undefined}
        />
      ) : null}
      {ending ? (
        <EndsWay
          title="Stop using the hub in this app?"
          text={ending}
          action="Stop using"
          onConfirm={() => hub.choice.stopUsing()}
          onClose={() => setEnding(undefined)}
        />
      ) : null}
      {replacing ? (
        <EndsWay
          title={`Choose ${hub.nameOf(replacing.computer) ?? another} as the hub?`}
          text={replacing.text}
          action="Choose"
          onConfirm={() => choose(replacing.computer)}
          onClose={() => setReplacing(undefined)}
        />
      ) : null}
      {!computer || page === "hub-computers" ? cleanup : null}
    </>
  );
}

function Words({ children }: { children: ReactNode }) {
  return <p className="px-3.5 text-ui text-muted">{children}</p>;
}

function Failure({ children }: { children: ReactNode }) {
  return <p className="px-3.5 text-small text-error wrap-anywhere">{children}</p>;
}

function ChosenElsewhere({ hub, computer }: { hub: HubComputers; computer: string }) {
  const { machines } = useMachines();
  const name = hub.nameOf(computer) ?? another;
  const isOwn = machines.some(({ serverId }) => serverId === computer);
  const { reach } = useChosenHub(hub);
  return (
    <SettingsGroup title={`${name} is chosen as the hub`}>
      <Words>
        {chosenOn("hub.computer", hub.nameOf) ?? "Shared settings"} ·{" "}
        {isOwn
          ? "This app does not use it yet."
          : "This app has no connection to it. Add one to use it here."}
      </Words>
      {reach.isOn ? (
        <Words>
          It also leads your devices to your computers: the SSH server of each can then be reached
          from the hub.
        </Words>
      ) : null}
      <div className="px-3.5 pt-2">
        {isOwn ? (
          <Button variant="primary" onClick={() => void hub.choose(computer)}>
            Use it in this app
          </Button>
        ) : (
          <Button onClick={() => openSettings("connections")}>Open Connections</Button>
        )}
      </div>
    </SettingsGroup>
  );
}

function Used({
  hub,
  computer,
  picture,
  onChange,
}: {
  hub: HubComputers;
  computer: string;
  picture: HubPicture;
  onChange: (() => void) | undefined;
}) {
  const state = picture.states.get(computer);
  const from = chosenOn("hub.computer", hub.nameOf);
  return (
    <SettingsGroup
      title={`${hub.nameOf(computer) ?? another} is the hub`}
      actions={onChange ? <Button onClick={onChange}>Choose another computer</Button> : null}
    >
      <Words>
        {state?.members ? "Reached" : state ? "Checking" : "Not connected"}
        {from ? ` · Chosen on ${from}` : null}
      </Words>
      {state?.closed !== undefined ? <Words>{asHub(state)}</Words> : null}
      {state?.problem ? <Failure>{state.problem}</Failure> : null}
    </SettingsGroup>
  );
}

function Computers({
  hub,
  computer,
  picture,
}: {
  hub: HubComputers;
  computer: string;
  picture: HubPicture;
}) {
  const now = useMinuteClock();
  useMachines();
  const [removing, setRemoving] = useState<NamedComputer>();
  const places = placesOf(computer, hub.known(), picture, now);
  const state = picture.states.get(computer);
  const removed = state?.removed ?? [];
  return (
    <>
      <SettingsGroup title="Computers that send their notices">
        {places.length ? (
          places.map((place) => (
            <PlaceRow
              key={place.computer}
              place={place}
              onRetry={() => void hub.join(place.computer)}
              onRemove={state && place.isMember ? () => setRemoving(place) : undefined}
            />
          ))
        ) : (
          <Words>No other computer. The hub tells your phone of its own sessions.</Words>
        )}
      </SettingsGroup>
      {removed.length ? (
        <SettingsGroup title="Removed" caption="These send nothing to the hub">
          {removed.map((gone) => {
            const name = hub.nameOf(gone.computer) ?? gone.name;
            const isConnected = picture.states.has(gone.computer);
            return (
              <ComputerLine
                key={gone.computer}
                name={name}
                detail={isConnected ? undefined : "Not connected"}
                end={
                  <Button
                    aria-label={`Add ${name} to the hub`}
                    disabled={!isConnected || picture.joining.has(gone.computer)}
                    onClick={() => void hub.join(gone.computer, true)}
                  >
                    Add
                  </Button>
                }
              />
            );
          })}
        </SettingsGroup>
      ) : null}
      {removing ? (
        <RemoveFromHub hub={hub} computer={removing} onClose={() => setRemoving(undefined)} />
      ) : null}
    </>
  );
}

function ComputerLine({
  icon,
  name,
  mark,
  detail,
  below,
  manage,
  end,
}: {
  icon?: ReactNode;
  name: string;
  mark?: ReactNode;
  detail?: string | undefined;
  below?: ReactNode;
  manage?: (() => void) | undefined;
  end?: ReactNode;
}) {
  const label = (
    <>
      <span className="flex items-center gap-2 text-ui">
        {name}
        {mark}
      </span>
      {detail ? <span className="text-small text-muted">{detail}</span> : null}
    </>
  );
  return (
    <div role="group" aria-label={name} className="flex min-h-11 items-center gap-3 px-3.5 py-1.5">
      {icon}
      <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
        {manage ? (
          <button
            type="button"
            aria-label={`Manage ${name}`}
            className="flex items-center justify-between rounded-row text-left hover:bg-hover"
            onClick={manage}
          >
            <span className="flex flex-col">{label}</span>
            <ChevronRight aria-hidden size={16} />
          </button>
        ) : (
          label
        )}
        {below}
      </div>
      {end}
    </div>
  );
}

function PlaceRow({
  place: { computer, name, text, problem, canRetry, isOld },
  onRetry,
  onRemove,
}: {
  place: Place;
  onRetry: () => void;
  onRemove: (() => void) | undefined;
}) {
  return (
    <div className="flex flex-col">
      <ComputerLine
        name={name}
        detail={text}
        below={isOld ? <UpdateOf computer={computer} /> : null}
        manage={onRemove}
        end={
          canRetry ? (
            <Button aria-label={`Try again with ${name}`} onClick={onRetry}>
              Try again
            </Button>
          ) : null
        }
      />
      {problem ? (
        <div className="flex flex-col gap-2 pb-2">
          <Failure>{problem.message}</Failure>
          {problem.command === undefined ? null : (
            <div className="px-3.5 text-small">
              <Command text={problem.command} />
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function RemoveFromHub({
  hub,
  computer: { computer, name },
  onClose,
}: {
  hub: HubComputers;
  computer: NamedComputer;
  onClose: () => void;
}) {
  const [isRemoving, setRemoving] = useState(false);
  const [hasFailed, setFailed] = useState(false);
  const { reach } = useChosenHub(hub);
  const { machines } = useMachines();
  const ends =
    endsWay(throughHub(machines, computer), "add it again") ??
    (reach.isUsed ? `Connections to ${name} through the hub end.` : "");
  const remove = async () => {
    setRemoving(true);
    setFailed(false);
    if (await hub.remove({ computer, name })) return onClose();
    setRemoving(false);
    setFailed(true);
  };
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={`Remove ${name} from the hub?`}
      description={`Its notices then reach your phone only while the phone is connected to ${name} itself. ${ends}`.trim()}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="danger" disabled={isRemoving} onClick={() => void remove()}>
            Remove
          </Button>
        </>
      }
    >
      {hasFailed ? (
        <p role="alert" className="text-small text-error">
          The hub did not answer. Check that it is connected, then try again.
        </p>
      ) : null}
    </Dialog>
  );
}

function Candidates({
  chosen,
  picture,
  onChoose,
  onCancel,
}: {
  chosen: string | null;
  picture: HubPicture;
  onChoose: (computer: string) => void;
  onCancel: (() => void) | undefined;
}) {
  const { machines } = useMachines();
  const all = candidates(machines, picture).filter(
    ({ computer }) => computer === undefined || computer !== chosen,
  );
  const best = chosen === null && all[0]?.isGood ? all[0] : undefined;
  return (
    <SettingsGroup
      title={chosen === null ? "Choose the hub" : "Choose another computer"}
      actions={onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
    >
      <Words>
        Best is one that is never turned off, such as a small server at home. With a single
        computer, choose that one.
      </Words>
      {all.map((one) => (
        <ComputerLine
          key={one.connection}
          icon={
            <ConnectionIcon
              machine={one.connection}
              className="size-4 shrink-0 stroke-[1.75] text-muted"
            />
          }
          name={one.name}
          mark={one === best ? <Badge variant="accent">Suggested</Badge> : null}
          detail={one.detail}
          below={one.isOld ? <UpdateHere machine={one.connection} /> : null}
          end={
            <Button
              variant={one === best ? "primary" : "default"}
              aria-label={`Choose ${one.name}`}
              disabled={!one.canBe}
              onClick={() => one.computer !== undefined && onChoose(one.computer)}
            >
              Choose
            </Button>
          }
        />
      ))}
      {machines.length ? null : <Words>Add a connection first.</Words>}
    </SettingsGroup>
  );
}

/** The MCP servers that an earlier hub ran for the others. Nothing sets them up on the next one. */
function McpBefore({
  hub,
  used,
  picture,
}: {
  hub: HubComputers;
  used: string | null;
  picture: HubPicture;
}) {
  const { machines } = useMachines();
  const earlier = [...picture.states].filter(
    ([id, { mcpBefore }]) => id !== used && !!mcpBefore?.length,
  );
  return earlier.map(([id, { mcpBefore = [] }]) => {
    const name = hub.nameOf(id) ?? another;
    const connection = machines.find(({ serverId }) => serverId === id)?.id;
    const [count, are, them] =
      mcpBefore.length === 1
        ? ["An MCP server", "is", "it"]
        : [`${mcpBefore.length} MCP servers`, "are", "them"];
    return (
      <SettingsGroup key={id} title={`MCP servers on ${name}`}>
        <Words>
          {count} ran there for your other computers and {are} only for {name} now.
          {used === null ? "" : ` Set ${them} up on the new hub if the others need ${them}.`}
        </Words>
        {connection === undefined ? null : (
          <div className="px-3.5 pt-2">
            <Button
              onClick={() => {
                chooseScope(connection);
                openSettings("mcp");
              }}
            >
              Show them
            </Button>
          </div>
        )}
      </SettingsGroup>
    );
  });
}

/** What an earlier hub left behind on a computer, until that computer is connected again. */
function Unclean({
  hub,
  computer,
  picture,
  left,
}: {
  hub: HubComputers;
  computer: string | null;
  picture: HubPicture;
  left: readonly NamedComputer[];
}) {
  const problems = [...picture.states].flatMap(([id, { problem }]) =>
    id === computer || problem === undefined ? [] : [{ id, problem }],
  );
  if (!left.length && !problems.length) return null;
  return (
    <SettingsGroup title="Still to clean up">
      {left.map((one) => (
        <ComputerLine
          key={one.computer}
          name={one.name}
          detail={
            picture.states.has(one.computer)
              ? "Cleaning up…"
              : "The earlier hub is taken off there when this app or your phone is next connected to it"
          }
        />
      ))}
      {problems.map(({ id, problem }) => (
        <Failure key={id}>
          {hub.nameOf(id) ?? another}: {problem}
        </Failure>
      ))}
    </SettingsGroup>
  );
}

function TurnOff({ hub }: { hub: HubComputers }) {
  const { computer, reach } = useChosenHub(hub);
  const { machines } = useMachines();
  const [isAsking, setAsking] = useState(false);
  if (computer === null) return null;
  const name = hub.nameOf(computer) ?? another;
  const ends =
    endsWay(throughHub(machines)) ?? (reach.isUsed ? "Connections through the hub end." : "");
  return (
    <div>
      <Button onClick={() => setAsking(true)}>Turn off the hub</Button>
      {isAsking ? (
        <Dialog
          open
          onOpenChange={() => setAsking(false)}
          title="Turn off the hub on all your devices?"
          description={`Your computers forget the way to ${name}, and ${name} lets them in no more. One that is not connected now does so when it is next connected. ${ends}`.trim()}
          footer={
            <>
              <DialogClose>
                <Button>Cancel</Button>
              </DialogClose>
              <Button
                variant="danger"
                onClick={() => {
                  setAsking(false);
                  void hub.choose(null);
                }}
              >
                Turn off
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}
