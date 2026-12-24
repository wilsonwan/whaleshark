import { cloudKeySchema, serviceAddressSchema, type Result } from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import type { Outcome } from "../sessions";
import { SettingsRow, type SettingsTarget } from "../settings";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";

type Saved = Result<"record.receiver">;

function useReceiver({ source, connection }: SettingsTarget, closed: number) {
  const [read, setRead] = useState<{ of: unknown; outcome: Outcome<Saved> }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    void source.recordReceiver().then((outcome) => {
      if (live) setRead({ of: connection, outcome });
    });
    return () => {
      live = false;
    };
  }, [source, connection, revision, closed]);
  return {
    outcome: read?.of === connection ? read.outcome : undefined,
    refresh: () => setRevision((now) => now + 1),
  };
}

export interface Editing {
  target: SettingsTarget;
  saved: Saved;
}

export function ReceiverRow({
  target,
  several,
  closed,
  edit,
}: {
  target: SettingsTarget;
  several: boolean;
  /** How often a form was closed. The row reads again what is saved each time. */
  closed: number;
  edit: (editing: Editing) => void;
}) {
  const { outcome, refresh } = useReceiver(target, closed);
  const saved = outcome?.ok ? outcome.value : undefined;
  const off = target.settings?.keepRecord === false;
  const description =
    saved?.address == null
      ? "Off. Sends the record to a telemetry service of your own"
      : off
        ? `Nothing is sent to ${saved.address} while the record is off`
        : `Sent to ${saved.address}`;
  return (
    <SettingsRow
      name={
        several
          ? `Send the record of ${target.name} to a receiver`
          : "Send the record to a receiver"
      }
      description={<span className="wrap-anywhere">{outcome ? description : "Reading…"}</span>}
      failure={outcome?.ok === false ? outcome.failure.message : off ? undefined : saved?.problem}
      control={(nameId) =>
        outcome?.ok === false ? (
          <Button onClick={refresh}>Try again</Button>
        ) : (
          <Button
            aria-describedby={nameId}
            disabled={!saved}
            onClick={() => saved && edit({ target, saved })}
          >
            {saved?.address == null ? "Set up…" : "Edit…"}
          </Button>
        )
      }
    />
  );
}

export function ReceiverForm({
  target: { name, source },
  saved,
  close,
}: {
  target: SettingsTarget;
  saved: Saved;
  close: () => void;
}) {
  const [address, setAddress] = useState(saved.address ?? "");
  const [withoutKey, setWithoutKey] = useState(false);
  const [busy, setBusy] = useState<"test" | "save">();
  const [failure, setFailure] = useState<string>();
  const [worked, setWorked] = useState(false);
  const keyField = useRef<HTMLInputElement>(null);
  const addressError = serviceAddressSchema.safeParse(address).error?.issues[0]?.message;
  const keyKept = saved.keySet && address === saved.address && !withoutKey;

  async function run(kind: "test" | "save", work: () => Promise<Outcome<unknown>>) {
    setFailure(undefined);
    setWorked(false);
    setBusy(kind);
    const outcome = await work();
    setBusy(undefined);
    if (!outcome.ok) setFailure(outcome.failure.message);
    else if (kind === "test") setWorked(true);
    else close();
  }

  function submit(kind: "test" | "save") {
    const typed = keyField.current?.value.trim() ?? "";
    if (typed && !cloudKeySchema.safeParse(typed).success) {
      setFailure("A key has up to 1,024 plain characters without spaces.");
      return;
    }
    const params = { address, ...(typed ? { key: typed } : !keyKept && { key: null }) };
    void run(kind, () =>
      kind === "test" ? source.testRecordReceiver(params) : source.setRecordReceiver(params),
    );
  }

  const changed = () => {
    setFailure(undefined);
    setWorked(false);
  };
  return (
    <Dialog
      open
      title={`Send the record of ${name}`}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      footer={
        <>
          {saved.address !== null && (
            <Button
              className="mr-auto"
              disabled={!!busy}
              onClick={() => void run("save", () => source.removeRecordReceiver())}
            >
              Stop sending
            </Button>
          )}
          <Button disabled={!!busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!!busy || !!addressError}
            onClick={() => submit("save")}
          >
            {busy === "save" ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      <p className="text-small text-muted wrap-anywhere">
        From when you save, {name} sends each new entry of its record to this address: times,
        counts, errors and ids. No messages, names or code. It must take OpenTelemetry over HTTP as
        JSON.
      </p>
      <label>
        Address
        <Input
          disabled={!!busy}
          value={address}
          placeholder="https://telemetry.example.org"
          aria-invalid={!!address && !!addressError}
          onValueChange={(value) => {
            setAddress(value);
            changed();
          }}
        />
      </label>
      {address && addressError && (
        <p role="alert" className="text-small text-error">
          {addressError}
        </p>
      )}
      <label>
        Key
        <Input
          ref={keyField}
          type="password"
          autoComplete="new-password"
          disabled={!!busy}
          placeholder={keyKept ? "Saved. Type to replace it" : "None"}
          onChange={changed}
        />
      </label>
      <div className="flex items-center gap-2 text-small text-muted">
        <p className="mr-auto">Sent as a bearer token. Stored on {name}.</p>
        {keyKept && (
          <Button
            disabled={!!busy}
            onClick={() => {
              setWithoutKey(true);
              changed();
            }}
          >
            Remove key
          </Button>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button disabled={!!busy || !!addressError} onClick={() => submit("test")}>
          Test
        </Button>
        <span role="status" className="text-small text-muted">
          {busy === "test"
            ? "Testing…"
            : worked
              ? "The receiver answered."
              : "Sends two empty messages."}
        </span>
      </div>
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
    </Dialog>
  );
}
