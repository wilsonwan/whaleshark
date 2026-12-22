import { useEffect, useRef, useState } from "react";
import { useDesktop } from "../connection/ServerSetup";
import type { DesktopPairing, PairingCode, PairingReply } from "../desktop/pairing";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { PairingQr } from "./PairingQr";
import { SettingsRow } from "./SettingsGroup";
import { cx, fieldLook } from "../ui/classes";

const samplePairing: DesktopPairing = {
  async read(port) {
    const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
    const addresses = ["100.101.102.103", "192.168.1.20"].map((address, index) => ({
      address,
      tailnet: index === 0,
      type: "ssh-ed25519",
      fingerprint: "SHA256:RXm/ruZ0eTzRXKwi1AQEDynB0VgHQ2ac9KPSFdf/YnA",
    }));
    const text =
      "whaleshark-pair 1\nname studio\nuser sam\n" +
      addresses.map(({ address, type }) => `addr ${address} ${port} ${type} ${key}\n`).join("");
    return { kind: "code", name: "studio", text, addresses, omitted: [], retryAfterMs: 5000 };
  },
  cancel() {},
};

export function PairAndroid({ sample = false }: { sample?: boolean }) {
  const desktop = useDesktop();
  const pairing = sample ? samplePairing : desktop.pairing;
  const [open, setOpen] = useState(false);
  if (!pairing)
    return (
      <p className="px-3.5 py-1.5 text-small text-muted">
        To add a connection to your phone, open Whaleshark on that computer, or add it by hand in
        the Android app.
      </p>
    );
  return (
    <>
      <SettingsRow
        name="Android"
        description={
          <span className="whitespace-normal">
            Show a code that adds this computer to your phone.
          </span>
        }
        control={() => <Button onClick={() => setOpen(true)}>Pair Android device…</Button>}
      />
      {open ? <PairingDialog pairing={pairing} onOpenChange={setOpen} /> : null}
    </>
  );
}

function Code({ code }: { code: PairingCode }) {
  const [copyMessage, setCopyMessage] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code.text);
      setCopyMessage("Copied");
    } catch {
      setCopyMessage("Could not copy. Select the text and copy it by hand.");
    }
  };
  const tailnet = code.addresses.find((item) => item.tailnet);
  return (
    <>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <PairingQr code={code} />
        <div className="flex min-w-44 flex-1 flex-col gap-2">
          <label>
            Pairing text
            <textarea
              readOnly
              rows={9}
              spellCheck={false}
              className={cx(fieldLook, "mt-1 w-full px-3 py-2 font-code text-code")}
              value={code.text}
            />
          </label>
          <Button onClick={() => void copy()}>Copy</Button>
          {copyMessage ? <p role="status">{copyMessage}</p> : null}
        </div>
      </div>
      <ul aria-label="Addresses" className="flex flex-col gap-2 font-code text-code wrap-anywhere">
        {code.addresses.map(({ address, type, fingerprint }) => (
          <li key={address}>
            <strong>{address}</strong> {type}
            <div>{fingerprint}</div>
          </li>
        ))}
      </ul>
      <p>
        This code holds no password or key that lets anyone in. Your phone signs in with its own
        key: open Phone key in the Android app, and add its line to{" "}
        <code>~/.ssh/authorized_keys</code> on this computer. With Tailscale SSH no key is needed.
      </p>
      {tailnet ? (
        <p>
          If Tailscale SSH is on, it may answer your phone with a host key of its own, which this
          app cannot see. Your phone then says the host key of {tailnet.address} changed, and does
          not connect. To fix it, compare the fingerprint the phone was offered with the one another
          machine in your tailnet has for this computer. Only if they are the same: in the Android
          app, open this machine's settings, choose Forget host key for that address, connect again,
          and trust that fingerprint.
        </p>
      ) : null}
    </>
  );
}

function PairingDialog({
  pairing,
  onOpenChange,
}: {
  pairing: DesktopPairing;
  onOpenChange: (open: boolean) => void;
}) {
  const [field, setField] = useState("22");
  const [request, setRequest] = useState({ port: 22 });
  const [reply, setReply] = useState<PairingReply>();
  const [ready, setReady] = useState(false);
  const nextRead = useRef(0);
  useEffect(() => {
    let active = true;
    let cooldown: ReturnType<typeof setTimeout>;
    const start = () => {
      nextRead.current = performance.now() + 5000;
      void pairing.read(request.port).then((result) => {
        if (!active) return;
        setReply(result);
        nextRead.current = performance.now() + result.retryAfterMs;
        if (result.retryAfterMs === 0) setReady(true);
        else cooldown = setTimeout(() => setReady(true), result.retryAfterMs);
      });
    };
    const delay = Math.ceil(nextRead.current - performance.now());
    const pending = delay > 0 ? setTimeout(start, delay) : undefined;
    if (!pending) start();
    return () => {
      active = false;
      clearTimeout(pending);
      clearTimeout(cooldown);
      pairing.cancel();
    };
  }, [pairing, request]);
  const port = Number(field);
  const valid = /^\d+$/.test(field) && port >= 1 && port <= 65535;
  const refresh = () => {
    if (!valid) return;
    setReply(undefined);
    setReady(false);
    setRequest({ port });
  };
  const commit = () => {
    if (port !== request.port) refresh();
  };
  const messages = {
    "too-large":
      "An SSH server answered on this computer, but none of its host keys fits in a pairing code. Add this computer by hand in the Android app.",
    "no-answer": `No SSH server answered on this computer at port ${request.port}. The phone connects over SSH, so turn on the SSH server, then refresh. If this computer uses only Tailscale SSH, add it by hand in the Android app.`,
    "no-address": "This computer has no network address a phone could reach.",
    missing: "The ssh-keyscan program was not found. Install the OpenSSH client programs.",
    "invalid-user":
      "Your user name cannot be put in a code. Add this computer by hand in the Android app.",
    failed: "Could not read this computer's pairing code. Try refreshing.",
  };
  return (
    <Dialog
      open
      size="large"
      title="Pair Android device"
      onOpenChange={onOpenChange}
      description="In the Android app, choose Add a machine, then Scan a QR code. If the camera cannot read the code, copy this text to the phone and choose Paste a code."
    >
      {pairing === samplePairing ? <p className="font-medium">Sample data</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">
          SSH port
          <Input
            className="w-24"
            value={field}
            inputMode="numeric"
            aria-invalid={!valid}
            onChange={(event) => setField(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
            }}
          />
        </label>
        <Button disabled={!ready || !reply || !valid} onClick={refresh}>
          Refresh
        </Button>
      </div>
      {!valid ? (
        <p role="alert">Use a port from 1 to 65535.</p>
      ) : !reply ? (
        <p role="status">Looking for this computer's addresses…</p>
      ) : port === request.port ? (
        <>
          {reply.kind === "code" ? (
            <Code code={reply} />
          ) : (
            <p role="status">{messages[reply.kind]}</p>
          )}
          {reply.kind === "code" || reply.kind === "too-large"
            ? reply.omitted.map((address) => (
                <p key={address}>{address} was left out, so that the code stays readable.</p>
              ))
            : null}
        </>
      ) : null}
    </Dialog>
  );
}
