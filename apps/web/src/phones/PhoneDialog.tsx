import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PairingCode } from "@whaleshark/protocol";
import { useDesktop } from "../connection";
import {
  pressYes,
  useBackground,
  type DesktopPhones,
  type DoorAgreement,
  type PhonesDoor,
} from "../desktop";
import { GuideLink } from "../help";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { BeforePhone } from "./BeforePhone";
import { OfferKeepRunning } from "./OfferKeepRunning";
import { PairingQr } from "./PairingQr";
import type { Pairing, PairingStep, PhonesSource } from "./source";

const phoneKeyFile = "~/.ssh/authorized_keys";

function CopyButton({ text, children }: { text: string; children: string }) {
  const [status, setStatus] = useState<"copied" | "failed">();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <span className="flex shrink-0 items-center gap-2">
      <Button size="small" onClick={() => void copy()}>
        {children}
      </Button>
      {status === "copied" ? <span role="status">Copied</span> : null}
      {status === "failed" ? (
        <span role="alert" className="text-error">
          Could not copy
        </span>
      ) : null}
    </span>
  );
}

function Command({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-card bg-fill px-3.5 py-2.5">
      <code className="font-code text-code select-text wrap-anywhere">{text}</code>
      <CopyButton text={text}>Copy command</CopyButton>
    </div>
  );
}

function Fingerprints({ code }: { code: PairingCode }) {
  return (
    <ul aria-label="Addresses" className="flex flex-col gap-1.5 wrap-anywhere">
      {code.addresses.map(({ address, port, type, fingerprint }) => (
        <li key={`${address} ${port}`}>
          <span className="text-primary">
            {address}
            {port === 22 ? "" : `, port ${port}`}
          </span>
          <div className="font-code text-code">
            {type} {fingerprint}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Details({ code }: { code: PairingCode }) {
  return (
    <details className="text-small text-muted">
      <summary>Details</summary>
      <div className="mt-2 flex flex-col gap-3">
        <p>
          The phone signs in as {code.user} and takes the first of these addresses that answers.
        </p>
        <Fingerprints code={code} />
        {code.omitted.length ? (
          <p>Left out, to keep the code easy to scan: {code.omitted.join(", ")}.</p>
        ) : null}
        <div className="flex flex-col items-start gap-2">
          <p>
            No camera? Copy the code as text and choose Paste a code on the phone. The text works
            for a few minutes and lets one phone ask, so do not share it.
          </p>
          <CopyButton text={code.text}>Copy as text</CopyButton>
        </div>
      </div>
    </details>
  );
}

function ByHand({ name, code }: { name: string; code: PairingCode | undefined }) {
  return (
    <>
      <ol className="flex list-decimal flex-col gap-1.5 pl-5">
        <li>
          On the phone, choose Add a connection and enter the address
          {code ? ` and the user name ${code.user}` : ` of ${name} and your user name there`}.
        </li>
        <li>Open Phone key on the phone and copy its line.</li>
        <li>
          Add that line to <code className="font-code text-code">{phoneKeyFile}</code> on {name}.
        </li>
      </ol>
      {code ? (
        <div className="flex flex-col gap-2 text-small text-muted">
          <p>The phone shows a fingerprint when it first connects. It must be one of these.</p>
          <Fingerprints code={code} />
        </div>
      ) : null}
    </>
  );
}

function PortForm({ onPort }: { onPort: (port: number) => void }) {
  const [text, setText] = useState("");
  const port = Number(text);
  const valid = /^\d{1,5}$/.test(text) && port >= 1 && port <= 65535;
  return (
    <form
      className="flex items-center gap-2 text-small"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onPort(port);
      }}
    >
      <label className="flex min-w-0 items-center gap-2 text-muted">
        SSH runs on another port
        <span className="w-20 shrink-0">
          <Input
            inputMode="numeric"
            value={text}
            aria-invalid={text !== "" && !valid}
            onChange={(event) => setText(event.target.value)}
          />
        </span>
      </label>
      <Button className="shrink-0" size="small" type="submit" disabled={!valid}>
        Use this port
      </Button>
    </form>
  );
}

const grouped = (number: string) => `${number.slice(0, 3)} ${number.slice(3)}`;

const makingText = {
  permission: `${pressYes}…`,
  linux: "Getting Linux ready. The first time takes a minute or two…",
  check: "Checking the way for the phone…",
};

/** Set when the phone comes in through this Windows computer. */
interface Windows {
  phones: DesktopPhones;
  step?: PhonesDoor["step"];
  /** No phone was let in before. */
  first: boolean;
}

const slowMs = 20_000;

/** The phone connects by itself, and the window closes then. */
function LetIn({ phone, name }: { phone: string; name: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), slowMs);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p role="status" className="wrap-anywhere">
      {slow
        ? `${phone} is let in, but it has not connected yet. Check that Whaleshark is open on it, and that it can reach ${name}: on the same network, or over Tailscale.`
        : `${phone} is let in. It connects in a moment.`}
    </p>
  );
}

interface View {
  title: string;
  body: ReactNode;
  footer?: ReactNode;
}

type Waiting = Exclude<PairingStep, { step: "connected" | "already" }>;

const isIn = (now: PairingStep): now is Exclude<PairingStep, Waiting> =>
  now.step === "connected" || now.step === "already";

function viewOf(
  now: Waiting,
  name: string,
  tools: {
    answer: (letIn: boolean) => void;
    answering: boolean;
    again: (port?: number) => void;
    /** Missing where only a code can let a phone in. */
    byHand?: () => void;
    close: () => void;
    making: string;
  },
): View {
  const title = "Add a phone";
  const byHand = tools.byHand ? (
    <Button onClick={tools.byHand}>Add by hand</Button>
  ) : (
    <Button onClick={tools.close}>Close</Button>
  );
  const over = (text: string): View => ({
    title,
    body: <p role="status">{text}</p>,
    footer: (
      <>
        <Button onClick={tools.close}>Close</Button>
        <Button variant="primary" onClick={() => tools.again()}>
          New code
        </Button>
      </>
    ),
  });
  switch (now.step) {
    case "making":
      return { title, body: <p role="status">{tools.making}</p> };
    case "code":
      return {
        title,
        body: (
          <>
            <p>Open Whaleshark on the phone, choose Add a connection and scan this code.</p>
            <div className="flex justify-center py-2">
              <PairingQr code={now.code} />
            </div>
            {now.note ? <p className="wrap-anywhere">{now.note}</p> : null}
            <Details code={now.code} />
            <GuideLink page="docs/connect-your-phone.md">How to connect your phone</GuideLink>
          </>
        ),
        footer: byHand,
      };
    case "asked":
      return {
        title: "Let this phone in?",
        body: (
          <div role="status" className="flex flex-col gap-3">
            <div className="flex flex-col items-center gap-1 rounded-card bg-fill px-4 py-5 text-center">
              <span className="max-w-full font-medium wrap-anywhere">{now.name}</span>
              <span
                aria-label={`Number ${now.number.split("").join(" ")}`}
                className="text-[28px] leading-tight font-semibold tabular-nums"
              >
                {grouped(now.number)}
              </span>
            </div>
            <p>
              Let it in only if the phone shows the same number. It can then do everything on {name}{" "}
              that this app can.
            </p>
          </div>
        ),
        footer: (
          <>
            <Button disabled={tools.answering} onClick={() => tools.answer(false)}>
              Refuse
            </Button>
            <Button variant="primary" disabled={tools.answering} onClick={() => tools.answer(true)}>
              Let in
            </Button>
          </>
        ),
      };
    case "let-in":
      return {
        title,
        body: <LetIn phone={now.name} name={name} />,
        footer: <Button onClick={tools.close}>Close</Button>,
      };
    case "refused":
      return over(`${now.name} was not let in.`);
    case "left":
      return over("The phone stopped waiting. Make a new code to try again.");
    case "expired":
      return over("The code ran out. A code works for five minutes.");
    case "lost":
      return over(`The connection to ${name} was lost, so the code no longer works.`);
    case "failed":
      return {
        title,
        body: (
          <p role="alert" className="text-error wrap-anywhere">
            {now.message}
          </p>
        ),
        footer: (
          <>
            {byHand}
            <Button variant="primary" onClick={() => tools.again()}>
              Try again
            </Button>
          </>
        ),
      };
    case "unavailable":
      return {
        title,
        body: (
          <>
            <p role="alert" className="wrap-anywhere">
              {now.refusal.message}
            </p>
            {now.refusal.command ? <Command text={now.refusal.command} /> : null}
            {now.refusal.reason === "no-ssh" ? <PortForm onPort={tools.again} /> : null}
          </>
        ),
        footer: (
          <>
            {byHand}
            <Button variant="primary" onClick={() => tools.again()}>
              Try again
            </Button>
          </>
        ),
      };
  }
}

/** The list shows the phone. The window stays only for a choice that is still open. */
function PhoneIsIn({ offers, onClose }: { offers: boolean; onClose: () => void }) {
  const [stays] = useState(offers);
  useEffect(() => {
    if (!stays) onClose();
  }, [stays, onClose]);
  if (!stays) return null;
  return (
    <Dialog
      open
      title="Add a phone"
      onOpenChange={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <OfferKeepRunning />
    </Dialog>
  );
}

function Steps({
  pairing,
  name,
  windows,
  onAgain,
  onClose,
}: {
  pairing: Pairing;
  name: string;
  windows?: Windows;
  onAgain: (port?: number) => void;
  onClose: () => void;
}) {
  const now = useSyncExternalStore(pairing.subscribe, pairing.step);
  const [answering, setAnswering] = useState(false);
  const [byHand, setByHand] = useState(false);
  const [first] = useState(windows?.first === true);
  const background = useDesktop().linux?.background;
  const { on: keepsRunning } = useBackground(background);
  const [code, setCode] = useState<PairingCode>();
  if (now.step === "code" && now.code !== code) setCode(now.code);
  if (isIn(now))
    return <PhoneIsIn offers={first && !!background && !keepsRunning} onClose={onClose} />;
  if (byHand && now.step !== "asked")
    return (
      <Dialog
        open
        title="Add by hand"
        onOpenChange={onClose}
        footer={<Button onClick={() => setByHand(false)}>Back</Button>}
      >
        <ByHand name={name} code={code} />
      </Dialog>
    );
  const view = viewOf(now, name, {
    answering,
    answer: (letIn) => {
      setAnswering(true);
      void pairing.answer(letIn).finally(() => setAnswering(false));
    },
    again: onAgain,
    byHand: windows ? undefined : () => setByHand(true),
    close: onClose,
    making: windows?.step ? makingText[windows.step] : "Making a code…",
  });
  return (
    <Dialog open title={view.title} onOpenChange={onClose} footer={view.footer}>
      {view.body}
    </Dialog>
  );
}

function OldServer({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <Dialog
      open
      title="Add a phone"
      onOpenChange={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <p>
        The server on {name} is too old to let a phone in. Update it on the Connections page, then
        try again.
      </p>
    </Dialog>
  );
}

/** Shows a code that adds this connection to a phone, and asks whether to let the phone in. */
export function PhoneDialog({
  source,
  name,
  windows,
  onClose,
}: {
  source: PhonesSource;
  name: string;
  windows?: Windows;
  onClose: () => void;
}) {
  const [pairing, setPairing] = useState<Pairing>();
  const [asked, setAsked] = useState<{ port?: number }>({});
  const phones = windows?.phones;
  const [agreement, setAgreement] = useState<DoorAgreement>();
  const agreed = !phones || agreement !== undefined;
  const [old] = useState(() => {
    const status = source.status();
    return status.status === "unavailable" && status.reason === "old-server";
  });
  useEffect(() => {
    if (old || !agreed) return;
    const made = source.pair({
      ...asked,
      ...(phones && agreement && { door: { phones, agreement } }),
    });
    const close = () => made.close();
    setPairing(made);
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, [source, asked, old, agreed, phones, agreement]);
  if (old) return <OldServer name={name} onClose={onClose} />;
  if (phones && !agreed)
    return <BeforePhone phones={phones} onAgree={setAgreement} onClose={onClose} />;
  if (!pairing) return null;
  return (
    <Steps
      pairing={pairing}
      name={name}
      windows={windows}
      onAgain={(port) => {
        setAgreement(undefined);
        if (phones) setPairing(undefined);
        setAsked(port === undefined ? {} : { port });
      }}
      onClose={onClose}
    />
  );
}
