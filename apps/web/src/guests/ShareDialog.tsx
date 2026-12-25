import { guestHidingText, maxGuestNameLength } from "@whaleshark/protocol";
import { useId, useState, type ReactNode } from "react";
import { GuideLink } from "../help";
import { sessionTitle, useSourceState } from "../sessions";
import { openSettings } from "../shell";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { SegmentedControl } from "../ui/SegmentedControl";
import { SuggestField } from "../ui/SuggestField";
import { share, useAsked } from "./asked";
import { useGuests, type GuestsNow } from "./context";
import type { Choices, Made } from "./links";
import { MadeLink } from "./MadeLink";
import { noteName, usedNames } from "./names";
import { guide, linksSetting, obstacleOf, opensFor, type Obstacle } from "./words";

const formId = "share-session";

/** The dialog in which a link to a session is made, once it is asked for. */
export function ShareDialogs() {
  const now = useGuests();
  const { sharing } = useAsked();
  if (!now || !sharing) return null;
  return <ShareDialog key={sharing.session} now={now} {...sharing} />;
}

function ShareDialog({
  now,
  session,
  invoker,
}: {
  now: GuestsNow;
  session: string;
  invoker: () => HTMLElement | null;
}) {
  const row = useSourceState()?.sessions.find(({ id }) => id === session);
  const [made, setMade] = useState<Made>();
  const [isMaking, setMaking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const computer = now.links.computerOf(session);
  const obstacle = made || computer === undefined ? undefined : obstacleOf(now, computer);
  const make = async (choices: Choices) => {
    setMaking(true);
    setProblem(undefined);
    const answer = await now.links.make(session, choices);
    setMaking(false);
    if ("problem" in answer) return setProblem(answer.problem);
    noteName(answer.value.name);
    setMade(answer.value);
  };
  return (
    <Dialog
      open
      onOpenChange={() => share(null)}
      finalFocus={invoker}
      title={made ? `Link for ${made.name}` : "Let someone watch"}
      description={row ? sessionTitle(row) : undefined}
      footer={
        made ? (
          <DialogClose>
            <Button variant="primary">Done</Button>
          </DialogClose>
        ) : obstacle ? (
          <Help obstacle={obstacle} now={now} onProblem={setProblem} />
        ) : (
          <Button variant="primary" type="submit" form={formId} disabled={isMaking}>
            {isMaking ? "Making the link…" : "Make link"}
          </Button>
        )
      }
    >
      {made ? (
        <MadeLink made={made} />
      ) : obstacle ? (
        <p>{obstacle.text}</p>
      ) : (
        <Form now={now} disabled={isMaking} onMake={(choices) => void make(choices)} />
      )}
      {problem === undefined ? null : (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {problem}
        </p>
      )}
    </Dialog>
  );
}

const helps: Record<Obstacle["help"], string> = {
  "choose hub": "Choose a hub",
  connect: "Open Connections",
  "switch on": "Switch on",
  "go on": "Go on with it",
  "see hub": "Open the hub",
};

function Help({
  obstacle: { help },
  now,
  onProblem,
}: {
  obstacle: Obstacle;
  now: GuestsNow;
  onProblem: (problem: string | undefined) => void;
}) {
  const act = async () => {
    if (help === "switch on") {
      const answer = await now.links.switchOn(true);
      return onProblem("problem" in answer ? answer.problem : undefined);
    }
    share(null);
    if (help === "connect") openSettings("connections");
    else openSettings("hub", help === "go on" ? linksSetting : undefined);
  };
  return (
    <Button variant="primary" onClick={() => void act()}>
      {helps[help]}
    </Button>
  );
}

function Form({
  now: { used, nameOf, picture },
  disabled,
  onMake,
}: {
  now: GuestsNow;
  disabled: boolean;
  onMake: (choices: Choices) => void;
}) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<Choices["scope"]>("new");
  const [lasts, setLasts] = useState<Choices["lasts"]>("day");
  const [isNameless, setNameless] = useState(false);
  const outside = picture.computers.get(used!)?.state?.outside;
  const taken = new Set(picture.guests.map((guest) => guest.name));
  return (
    <form
      id={formId}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        const given = name.trim();
        setNameless(!given);
        if (given) onMake({ name: given, scope, lasts });
      }}
    >
      <Labelled label="Who is it for?">
        {() => (
          <SuggestField
            aria-label="Who is it for?"
            placeholder="A name, for you alone"
            suggestions={usedNames().filter((used) => !taken.has(used))}
            value={name}
            onValueChange={(next) => {
              setNameless(false);
              setName(next.slice(0, maxGuestNameLength));
            }}
          />
        )}
      </Labelled>
      {isNameless ? (
        <p role="alert" className="-mt-2 text-small text-error">
          Give a name, so that you know later whose link it is.
        </p>
      ) : null}
      <Labelled label="They see">
        {(id) => (
          <SegmentedControl
            aria-labelledby={id}
            value={scope}
            onValueChange={setScope}
            options={[
              { value: "new", label: "From now on" },
              { value: "all", label: "The whole conversation" },
            ]}
          />
        )}
      </Labelled>
      <Labelled label="For">
        {(id) => (
          <SegmentedControl
            aria-labelledby={id}
            value={lasts}
            onValueChange={setLasts}
            options={[
              { value: "hour", label: "An hour" },
              { value: "day", label: "A day" },
              { value: "week", label: "A week" },
            ]}
          />
        )}
      </Labelled>
      <p className="flex flex-wrap items-center gap-2">
        {opensFor(outside?.to ?? "here", nameOf(used!) ?? "your hub")}
        {outside ? (
          <Button
            size="small"
            aria-label="Change who can open it"
            onClick={() => {
              share(null);
              openSettings("hub", linksSetting);
            }}
          >
            Change
          </Button>
        ) : null}
      </p>
      <div className="flex flex-col gap-1.5 text-small text-muted">
        <p>
          They can read along in a browser: what you write, the answers, and a line for each step.
          They cannot write, answer or open files.
        </p>
        <p>{guestHidingText}</p>
        <GuideLink page={guide}>More about guests</GuideLink>
      </div>
    </form>
  );
}

function Labelled({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col items-start gap-1.5">
      <span id={id} className="text-small text-muted">
        {label}
      </span>
      {children(id)}
    </div>
  );
}
