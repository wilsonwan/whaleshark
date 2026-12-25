import type { GuestAudience, GuestsOutside } from "@whaleshark/protocol";
import { useState } from "react";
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
import { guide, linksSetting } from "./words";

type Act = (act: () => Promise<{ problem: string } | { value: unknown }>) => Promise<void>;

/** Who may look in on sessions, on the page of the hub that serves them. */
export function GuestSettings() {
  const now = useGuests();
  const [problem, setProblem] = useState<string>();
  if (!now || now.used === null) return null;
  const { links, picture, nameOf, used } = now;
  const state = picture.computers.get(used)?.state;
  if (!state) return null;
  const act: Act = async (run) => {
    setProblem(undefined);
    const answer = await run();
    if ("problem" in answer) setProblem(answer.problem);
  };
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
      {state.on ? (
        <>
          {state.outside ? (
            <Outside now={now} outside={state.outside} name={nameOf(used) ?? "the hub"} act={act} />
          ) : null}
          <All now={now} />
          {state.outside?.signedIn ? <SignOut now={now} act={act} /> : null}
        </>
      ) : null}
    </SettingsGroup>
  );
}

function Outside({
  now: { links, picture },
  outside,
  name,
  act,
}: {
  now: GuestsNow;
  outside: GuestsOutside;
  name: string;
  act: Act;
}) {
  const [asked, setAsked] = useState<Exclude<GuestAudience, "here">>();
  const wasJoined = outside.signedIn || outside.name !== undefined || outside.to !== "here";
  const choose = (to: GuestAudience) => {
    if (to === "here" || wasJoined) {
      setAsked(undefined);
      if (to !== outside.to) void act(() => links.letIn(to));
    } else setAsked(to);
  };
  return (
    <div className="flex flex-col gap-3 px-3.5 py-2">
      <span id="guest-audience" className="text-ui">
        Who can open them
      </span>
      <RadioGroup
        aria-labelledby="guest-audience"
        value={asked ?? outside.to}
        onValueChange={choose}
        options={[
          { value: "here", label: `On ${name}` },
          { value: "network", label: "My Tailscale network" },
          { value: "anyone", label: "Anyone with the link" },
        ]}
      />
      {picture.guests.length && asked === undefined ? (
        <p className="text-small text-muted">Another choice ends the links below.</p>
      ) : null}
      {asked ? (
        <div className="flex flex-col items-start gap-2 text-ui">
          <p>
            A small program of about 7 MB is then fetched to {name}. It joins your own Tailscale
            network as a device of its own, and is open only while a guest link lives.
            {asked === "anyone"
              ? " Strangers can then reach the door of the page, but they see nothing without a link."
              : ""}
          </p>
          <Button
            variant="primary"
            onClick={() => {
              setAsked(undefined);
              void act(() => links.letIn(asked));
            }}
          >
            Go on
          </Button>
        </div>
      ) : (
        <Way outside={outside} links={links} act={act} />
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
  links,
  act,
}: {
  outside: GuestsOutside;
  links: GuestsNow["links"];
  act: Act;
}) {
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
            <Button variant="primary" onClick={() => void act(() => links.letIn(to, confirm))}>
              Use this name
            </Button>
            <Button onClick={() => void act(() => links.letIn("here"))}>Not now</Button>
          </span>
        </>
      ) : null}
      {is === "step" && link !== undefined ? (
        <ButtonLink variant="primary" href={link}>
          Open Tailscale
        </ButtonLink>
      ) : null}
      {is === "stopped" ? (
        <Button onClick={() => void act(() => links.lookAgain())}>Try again</Button>
      ) : null}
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
              ? "Every guest link ends now. To let guests in from outside again, you sign in once more."
              : "To let guests in from outside again, you sign in once more."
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
