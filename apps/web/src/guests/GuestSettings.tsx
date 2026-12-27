import { HubRow } from "../hub";
import { openSettings, useOverlays } from "../shell";
import type { GuestAudience, GuestsOutside } from "@whaleshark/protocol";
import { useId, useState } from "react";
import { GuideLink } from "../help";
import { sessionTitle, useSourceState } from "../sessions";
import { SettingsGroup, SettingsRow } from "../settings";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { RadioGroup } from "../ui/RadioGroup";
import { Switch } from "../ui/Switch";
import { useGuests, type GuestsNow } from "./context";
import { GuestList } from "./GuestList";
import type { Guest } from "./links";
import { guide, linksSetting, opensFor } from "./words";

type Access = { letIn: (to: GuestAudience, name?: string) => void; retry: () => void };
type Act = (act: () => Promise<{ problem: string } | { value: unknown }>) => Promise<void>;

/** Who may look in on sessions, on the page of the hub that serves them. */
export function GuestSettings() {
  const now = useGuests();
  const page = useOverlays().lastSettings;
  const [problem, setProblem] = useState<string>();
  if (!now || now.used === null) return null;
  const { links, picture, nameOf, used } = now;
  const state = picture.computers.get(used)?.state;
  const outside = state?.outside;
  const status = outside
    ? outside.signedIn
      ? "Signed in"
      : "Signed out"
    : state || picture.old.has(used)
      ? "Update server"
      : "Checking";
  if (page === "hub")
    return (
      <>
        <HubRow title="Guest links" detail={state ? (state.on ? "On" : "Off") : status} />
        <HubRow title="Tailscale" detail={status} />
      </>
    );
  if (!state) return <p>{status}</p>;
  const act: Act = async (run) => {
    setProblem(undefined);
    const answer = await run();
    if ("problem" in answer) setProblem(answer.problem);
  };
  const access: Access = {
    letIn: (to, name) => void act(() => links.letIn(to, name)),
    retry: () => void act(() => links.lookAgain()),
  };
  if (page === "hub-tailscale") {
    const name = nameOf(used) ?? "the hub";
    return (
      <SettingsGroup title="Tailscale">
        <p>
          {status} on {name}
        </p>
        <p>
          Guest links and webhooks use this sign-in. Connections to computers use Tailscale
          separately.
        </p>
        {problem ? <p role="alert">{problem}</p> : null}
        {outside && state.on ? (
          !outside.signedIn && outside.to === "here" ? (
            <Outside
              signIn
              count={picture.guests.length}
              outside={outside}
              name={name}
              {...access}
            />
          ) : (
            <>
              <p>Guest links · {opensFor(outside.to, name)}</p>
              <Way outside={outside} {...access} />
            </>
          )
        ) : null}
        {outside && !state.on ? (
          <Button onClick={() => openSettings("hub-guests")}>Guest links are off</Button>
        ) : null}
        {outside?.signedIn ? <SignOut now={now} act={act} /> : null}
      </SettingsGroup>
    );
  }
  return (
    <SettingsGroup title="Guests" note={<GuideLink page={guide}>How guest links work</GuideLink>}>
      <SettingsRow
        name={linksSetting}
        description={
          state.closed ?? "Someone can watch a session in a browser, with a link you make"
        }
        failure={problem ?? null}
        control={(id) => (
          <Switch
            aria-labelledby={id}
            checked={state.on}
            disabled={state.closed !== undefined && !state.on}
            onCheckedChange={(on) => void act(() => links.switchOn(on))}
          />
        )}
      />
      <HubRow title="Tailscale" detail={status} />
      {state.on ? (
        <>
          {state.outside ? (
            <Outside
              count={picture.guests.length}
              outside={state.outside}
              name={nameOf(used) ?? "the hub"}
              {...access}
            />
          ) : null}
          <All now={now} />
        </>
      ) : null}
    </SettingsGroup>
  );
}

export function Outside({
  count,
  webhooks = false,
  signIn = false,
  outside,
  name,
  letIn,
  retry,
}: {
  count?: number;
  webhooks?: boolean;
  signIn?: boolean;
  outside: GuestsOutside;
  name: string;
} & Access) {
  const audience = useId();
  const [asked, setAsked] = useState<Exclude<GuestAudience, "here">>();
  const wasJoined = outside.signedIn || outside.name !== undefined || outside.to !== "here";
  const choose = (to: GuestAudience) => {
    if (to === "here" || wasJoined) {
      setAsked(undefined);
      if (to !== outside.to) letIn(to);
    } else setAsked(to);
  };
  return (
    <div className="flex flex-col gap-3 px-3.5 py-2">
      {signIn ? (
        asked ? (
          <p>
            Guest links will open on your Tailscale network.
            {count ? " This ends the current guest links." : ""}
          </p>
        ) : (
          <Button variant="primary" onClick={() => setAsked("network")}>
            Sign in to Tailscale
          </Button>
        )
      ) : (
        <>
          <span id={audience} className="text-ui">
            {webhooks ? "Who can reach the hub" : "Who can open them"}
          </span>
          <RadioGroup
            aria-labelledby={audience}
            value={asked ?? outside.to}
            onValueChange={choose}
            options={[
              { value: "here", label: `On ${name}` },
              { value: "network", label: "My Tailscale network" },
              {
                value: "anyone",
                label: webhooks ? "Anyone with the address" : "Anyone with the link",
              },
            ]}
          />
          {count && asked === undefined ? (
            <p className="text-small text-muted">Another choice ends the links below.</p>
          ) : null}
        </>
      )}
      {asked ? (
        <div className="flex flex-col items-start gap-2 text-ui">
          <p>
            A small program of about 7 MB is then fetched to {name}. It joins your own Tailscale
            network as a device of its own, and is open only while{" "}
            {webhooks ? "webhooks and at least one webhook are on." : "a guest link lives."}
            {asked === "anyone"
              ? webhooks
                ? " Anyone can send a request. Each delivery needs a signature."
                : " Strangers can then reach the door of the page, but they see nothing without a link."
              : ""}
          </p>
          <Button
            variant="primary"
            onClick={() => {
              setAsked(undefined);
              letIn(asked);
            }}
          >
            Go on
          </Button>
        </div>
      ) : (
        <Way outside={outside} letIn={letIn} retry={retry} />
      )}
    </div>
  );
}

const tones: Partial<Record<GuestsOutside["is"], string>> = {
  step: "text-appr-badge-fg",
  on: "text-done",
  stopped: "text-error",
};

/** How the way in from outside stands, with the one thing that the person can do for it. */
function Way({
  outside: { to, is, text, link, confirm, name, notes },
  letIn,
  retry,
}: {
  outside: GuestsOutside;
} & Access) {
  const said = is === "on" && name !== undefined ? `Open at ${name}` : text;
  return (
    <div className="flex flex-col items-start gap-2 empty:hidden">
      {said === undefined ? null : (
        <p role="status" data-way={is} className={`wrap-anywhere ${tones[is] ?? "text-muted"}`}>
          {said}
        </p>
      )}
      {is === "step" && confirm !== undefined && to !== "here" ? (
        <>
          <code className="font-code text-code select-text wrap-anywhere">{confirm}</code>
          <span className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => letIn(to, confirm)}>
              Use this name
            </Button>
            <Button onClick={() => letIn("here")}>Not now</Button>
          </span>
        </>
      ) : null}
      {is === "step" && link !== undefined ? (
        <ButtonLink variant="primary" href={link}>
          Open Tailscale
        </ButtonLink>
      ) : null}
      {is === "stopped" ? <Button onClick={retry}>Try again</Button> : null}
      {notes.map((note) => (
        <p
          key={note.text}
          className={`text-small ${note.act ? "text-appr-badge-fg" : "text-muted"}`}
        >
          {note.text}
        </p>
      ))}
    </div>
  );
}

function All({ now: { links, picture, nameOf } }: { now: GuestsNow }) {
  const sessions = useSourceState()?.sessions;
  if (!picture.guests.length) return null;
  const titleOf = ({ session, computer }: Guest) => {
    const row = sessions?.find(({ id }) => id === session);
    return row ? sessionTitle(row) : `A session on ${nameOf(computer) ?? "another computer"}`;
  };
  return (
    <div className="flex flex-col gap-2 px-3.5 py-2">
      <GuestList links={links} guests={picture.guests} titleOf={titleOf} />
    </div>
  );
}

function SignOut({ now: { links, picture }, act }: { now: GuestsNow; act: Act }) {
  const [isAsking, setAsking] = useState(false);
  return (
    <div className="px-3.5 pt-2">
      <Button onClick={() => setAsking(true)}>Sign out of Tailscale</Button>
      {isAsking ? (
        <Dialog
          open
          onOpenChange={() => setAsking(false)}
          title="Sign out of Tailscale?"
          description={
            picture.guests.length
              ? "Every guest link ends now. Webhooks are switched off too. To open either from outside again, you sign in once more."
              : "Webhooks are switched off too. To open either from outside again, you sign in once more."
          }
          footer={
            <>
              <DialogClose>
                <Button>Cancel</Button>
              </DialogClose>
              <Button
                variant="danger"
                onClick={() => {
                  setAsking(false);
                  void act(() => links.signOut());
                }}
              >
                Sign out
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}
