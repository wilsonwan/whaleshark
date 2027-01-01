import {
  cloudKeySchema,
  customLimitsFeature,
  serviceAddressSchema,
  type Result,
} from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { failed, hasFeature, ready, type Outcome } from "../sessions";
import { SettingsGroup, SettingsRow, type SettingsTarget, useEveryTarget } from "../settings";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { connectionId, customSourceChanged } from "../usage";

export function CustomLimits() {
  const [chosen, choose] = useState<string | null>(null);
  const targets = useEveryTarget();
  const supported = targets.filter(
    (t) => ready(t.connection) && hasFeature(t.connection, customLimitsFeature),
  );
  if (!supported.length) return null;
  const several = targets.length > 1;
  const target = several ? supported.find((t) => t.machine === chosen) : supported[0];
  return (
    <SettingsGroup
      title="Custom limits"
      actions={
        several && (
          <Select
            aria-label="Custom limits computer"
            className="max-w-56"
            placeholder="Choose a computer"
            items={supported.flatMap(({ machine, name }) =>
              machine ? [{ value: machine, label: name }] : [],
            )}
            value={target?.machine ?? null}
            onValueChange={choose}
          />
        )
      }
      note={
        <p className="text-small text-muted">
          {target
            ? `Read the address and keep the key on ${target.name}. See the figures in Usage → Limits under All agents.`
            : "Choose one computer to set up custom limits."}
        </p>
      }
    >
      {target && (
        <Source key={target.machine + "/" + connectionId(target.connection)} target={target} />
      )}
    </SettingsGroup>
  );
}

type Details = Result<"usage.limitSource">;

function Source({ target: { source, name } }: { target: SettingsTarget }) {
  const [saved, setSaved] = useState<Details>();
  const [editing, edit] = useState(false);
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [clear, setClear] = useState(false);
  const endpoint = address.trim();
  const host = URL.parse(endpoint)?.host;
  const retain = saved?.keySet && endpoint === saved.address;
  useEffect(() => {
    let live = true;
    void source
      .limitSource()
      .catch(() => failed<never>("Cannot read the custom limits settings."))
      .then((result) => {
        if (!live) return;
        if (result.ok) setSaved(result.value);
        else fail(result.failure.message);
      });
    return () => {
      live = false;
    };
  }, [source]);

  function open(next: boolean) {
    if (locked.current) return;
    setAddress(saved?.address ?? "");
    setLabel(saved?.name === URL.parse(saved?.address ?? "")?.host ? "" : (saved?.name ?? ""));
    setKey("");
    setClear(false);
    fail("");
    edit(next);
  }

  async function change(send: () => Promise<Outcome<void>>, next: Details) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    fail("");
    try {
      const result = await send();
      if (!result.ok) return fail(result.failure.message);
      customSourceChanged(source);
      setSaved(next);
      setKey("");
      edit(false);
    } catch {
      fail("Could not save the limits source. Check the connection.");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function submit() {
    if (!serviceAddressSchema.safeParse(endpoint).success)
      return fail("Use HTTPS or loopback HTTP without credentials, a query or a fragment.");
    if (key && !cloudKeySchema.safeParse(key).success)
      return fail("Use a bearer key of up to 1,024 printable characters without spaces.");
    const title = label.trim();
    void change(
      () =>
        source.setLimitSource({
          address: endpoint,
          ...(title && { name: title }),
          ...(key ? { key } : clear ? { key: null } : {}),
        }),
      {
        address: endpoint,
        name: title || host!,
        enabled: true,
        keySet: !!key || (!!retain && !clear),
      },
    );
  }

  return (
    <>
      {saved?.address && (
        <SettingsRow
          name={saved.name ?? saved.address}
          description={saved.address}
          control={(id) => (
            <Switch
              aria-labelledby={id}
              checked={saved.enabled}
              disabled={busy}
              onCheckedChange={(enabled) =>
                void change(() => source.enableLimitSource(enabled), { ...saved, enabled })
              }
            />
          )}
        />
      )}
      {saved && (
        <div className="flex gap-2 px-3.5 py-2">
          <Dialog
            size="narrow"
            title="Custom limits"
            description={`Check and save the address on ${name}. Saving turns the source on.`}
            open={editing}
            onOpenChange={open}
            trigger={<Button disabled={busy}>{saved.address ? "Edit" : "Add source"}</Button>}
          >
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <label>
                Address
                <Input required value={address} disabled={busy} onValueChange={setAddress} />
              </label>
              <label>
                Bearer key (optional)
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={key}
                  disabled={busy || clear}
                  onValueChange={setKey}
                  placeholder={retain && !clear ? "Leave blank to keep the saved key" : ""}
                />
              </label>
              <label>
                Display name (optional)
                <Input
                  value={label}
                  disabled={busy}
                  maxLength={100}
                  placeholder={host}
                  onValueChange={setLabel}
                />
              </label>
              {retain && (
                <Switch
                  label="Clear saved key"
                  disabled={busy}
                  checked={clear}
                  onCheckedChange={(value) => {
                    setKey("");
                    setClear(value);
                  }}
                />
              )}
              {error && (
                <p role="alert" className="text-error">
                  {error}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" disabled={busy} onClick={() => open(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy} variant="primary">
                  {busy ? "Checking…" : "Check and save"}
                </Button>
              </div>
            </form>
          </Dialog>
          {saved.address && (saved.enabled || saved.keySet) && (
            <Button
              disabled={busy}
              onClick={() =>
                void change(() => source.disconnectLimitSource(), {
                  ...saved,
                  enabled: false,
                  keySet: false,
                })
              }
            >
              Disconnect
            </Button>
          )}
        </div>
      )}
      {!editing && error && (
        <p role="alert" className="px-3.5 text-error">
          {error}
        </p>
      )}
    </>
  );
}
