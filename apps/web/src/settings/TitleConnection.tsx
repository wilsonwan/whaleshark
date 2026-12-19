import {
  cloudKeySchema,
  titleEndpointSchema,
  titleModelSchema,
  type TitleApi,
} from "@whaleshark/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { plainText } from "../git/paths";
import type { SessionSource } from "../sessions/data";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Select as SearchSelect } from "../ui/SearchSelect";
import { Select } from "../ui/Select";
import type { SettingsTarget } from "./scope";
import { SettingsRow } from "./SettingsGroup";

export type ApiStatus = Awaited<ReturnType<SessionSource["titleApiState"]>> | undefined;

export function useTitleApiState(target?: SettingsTarget) {
  const source = target?.source;
  const api = target?.settings?.titleApi;
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<ApiStatus>();
  useEffect(() => {
    let current = true;
    setStatus(undefined);
    if (source)
      void source.titleApiState().then((reply) => {
        if (current) setStatus(reply);
      });
    return () => {
      current = false;
    };
  }, [source, target?.connection, api?.kind, api?.address, revision]);
  return { status, refresh: () => setRevision((n) => n + 1) };
}

interface ConnectionProps {
  target: SettingsTarget;
  status: ApiStatus;
  refresh: () => void;
}

export function TitleConnection({ target, status, refresh }: ConnectionProps) {
  const [open, setOpen] = useState(false);
  const saved = target.settings?.titleApi;
  const keySet = status?.ok && status.value.keySet;
  return (
    <SettingsRow
      name="Model API"
      description={
        <span className="block wrap-anywhere">
          {target.name} only.{" "}
          {saved
            ? `${plainText(saved.model)} at ${saved.address}.`
            : "Set up a connection before or after choosing the title writer."}{" "}
          {saved &&
            status?.ok &&
            (keySet
              ? "Key set."
              : saved.kind === "anthropic"
                ? "Key not set. Add a key to use Anthropic."
                : "Key not set (optional).")}
        </span>
      }
      failure={status?.ok === false ? "Could not read the model API settings." : undefined}
      control={() => (
        <>
          {status?.ok === false ? (
            <Button onClick={refresh}>Try again</Button>
          ) : (
            <Button disabled={!status} onClick={() => setOpen(true)}>
              {saved ? "Edit connection…" : "Set up…"}
            </Button>
          )}
          {open && (
            <ConnectionForm
              target={target}
              keySet={!!keySet}
              ready={!!status?.ok}
              close={() => setOpen(false)}
              refresh={refresh}
            />
          )}
        </>
      )}
    />
  );
}

const fills = [
  ["OpenAI", "openai", "https://api.openai.com/v1"],
  ["Anthropic", "anthropic", "https://api.anthropic.com/v1"],
  ["OpenRouter", "openai", "https://openrouter.ai/api/v1"],
  ["Local", "openai", "http://localhost:11434/v1"],
] as const;

interface FormProps extends Omit<ConnectionProps, "status"> {
  keySet: boolean;
  ready: boolean;
  close: () => void;
}

function ConnectionForm({ target, keySet, ready, close, refresh }: FormProps) {
  const { name, source, connection } = target;
  const saved = target.settings?.titleApi;
  const [initialConnection] = useState(connection);
  const [kind, setKind] = useState<TitleApi["kind"]>(saved?.kind ?? "openai");
  const [address, setAddress] = useState(saved?.address ?? "");
  const [model, setModel] = useState(saved?.model ?? "");
  const [models, setModels] = useState<string[]>();
  const [busy, setBusy] = useState<"check" | "save">();
  const [failure, setFailure] = useState<string>();
  const [confirm, setConfirm] = useState<"delete" | "change">();
  const [keyAction, setKeyAction] = useState<"enter" | "remove" | "checked">();
  const password = useRef<HTMLInputElement>(null);
  const keyField = useCallback((field: HTMLInputElement | null) => {
    password.current = field;
    if (field)
      return () => {
        field.value = "";
        password.current = null;
      };
  }, []);
  const endpoint = { kind, address };
  const changed = kind !== saved?.kind || address !== saved.address;
  const stored = keySet && !changed;
  const addressError = titleEndpointSchema.safeParse(endpoint).error?.issues[0]?.message;
  const modelValid = titleModelSchema.safeParse(model).success;
  const reconnected = initialConnection !== connection;
  const locked = !!busy || !!confirm || reconnected;

  function changeEndpoint(nextKind: TitleApi["kind"], nextAddress: string) {
    setKind(nextKind);
    setAddress(nextAddress);
    setModels(undefined);
    setFailure(undefined);
    setKeyAction(undefined);
  }

  function validKey() {
    if (keyAction !== "enter" || cloudKeySchema.safeParse(password.current?.value.trim()).success)
      return true;
    setFailure("Use 1 to 1,024 printable ASCII characters without spaces.");
    password.current?.focus();
    return false;
  }

  function takeKey() {
    const field = password.current;
    if (!field) return undefined;
    const key = field.value.trim();
    field.value = "";
    return key;
  }

  async function check() {
    if (!validKey()) return;
    setFailure(undefined);
    setModels(undefined);
    setBusy("check");
    if (keyAction === "enter") setKeyAction("checked");
    try {
      const reply = await source.checkTitleApi({
        endpoint,
        key: keyAction === "remove" ? null : takeKey(),
      });
      if (reply.ok) setModels([...new Set(reply.value.models)]);
      else setFailure(plainText(reply.failure.message));
    } catch {
      setFailure("Could not check the model API.");
    } finally {
      setBusy(undefined);
    }
  }

  async function save(remove = false) {
    if (!remove && !validKey()) return;
    if (!remove && changed && keySet && !confirm) return setConfirm("change");
    setConfirm(undefined);
    setBusy("save");
    setFailure(undefined);
    try {
      if (!remove && changed && saved && !confirm) {
        const latest = await source.titleApiState();
        if (!latest.ok) return setFailure("Could not check whether a key is set. Try again.");
        if (latest.value.keySet) return setConfirm("change");
      }
      if (source.getConnection() !== initialConnection)
        return setFailure("The connection changed. Reopen the form.");
      if (remove || changed || model !== saved?.model) {
        const result = await source.updateSettings({
          titleApi: remove ? null : { ...endpoint, model },
        });
        if (!result.ok) return setFailure(plainText(result.failure.message));
      }
      if (!remove && (keyAction === "enter" || keyAction === "remove")) {
        if (source.getConnection() !== connection)
          return setFailure("The connection changed. Check the key on this machine.");
        if (keyAction === "enter" && !password.current) return;
        const result =
          keyAction === "enter"
            ? await source.setTitleKey({ ...endpoint, key: takeKey()! })
            : await source.removeTitleKey();
        setKeyAction(undefined);
        if (!result.ok)
          return setFailure("Could not change the key. Check the saved connection and try again.");
      }
      close();
    } catch {
      setFailure("Could not confirm the change. Check the connection before trying again.");
    } finally {
      refresh();
      setBusy(undefined);
    }
  }

  return (
    <Dialog
      open
      title={`Model API on ${name}`}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      footer={
        <>
          {saved && (
            <Button disabled={locked} className="mr-auto" onClick={() => setConfirm("delete")}>
              Remove connection…
            </Button>
          )}
          <Button disabled={!!busy} onClick={() => (confirm ? setConfirm(undefined) : close())}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              !!busy ||
              !ready ||
              reconnected ||
              (confirm !== "delete" && (!!addressError || !modelValid))
            }
            onClick={() => void save(confirm === "delete")}
          >
            {confirm === "delete"
              ? "Remove connection"
              : confirm
                ? "Save changes"
                : busy === "save"
                  ? "Saving…"
                  : "Save"}
          </Button>
        </>
      }
    >
      <p className="text-small text-muted wrap-anywhere">
        When Model API is the title writer, session text for titles, branch names, pull request text
        and dictation clean-up is sent to {!address || addressError ? "the address below" : address}
        .
      </p>
      <div className="flex items-center justify-between gap-2">
        Kind
        <Select
          aria-label="Kind"
          disabled={locked}
          className="w-52"
          value={kind}
          items={[
            { value: "openai", label: "OpenAI-compatible" },
            { value: "anthropic", label: "Anthropic" },
          ]}
          onValueChange={(value) => changeEndpoint(value, address)}
        />
      </div>
      <label>
        Address
        <Input
          disabled={locked}
          value={address}
          placeholder="Base URL including the version"
          aria-invalid={!!address && !!addressError}
          onValueChange={(value) => changeEndpoint(kind, value)}
        />
      </label>
      {address && addressError && (
        <p role="alert" className="text-small text-error">
          {addressError}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {fills.map(([label, preset, url]) => (
          <Button key={label} disabled={locked} onClick={() => changeEndpoint(preset, url)}>
            {label}
          </Button>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="mr-auto">Key {stored && keyAction !== "remove" ? "set" : "not set"}</span>
        {keyAction === "enter" || keyAction === "remove" ? (
          <Button
            disabled={locked}
            onClick={() => {
              setFailure(undefined);
              setKeyAction(undefined);
            }}
          >
            Undo
          </Button>
        ) : (
          <>
            <Button
              aria-label={stored ? "Replace key" : "Add key"}
              disabled={locked || !!addressError}
              onClick={() => {
                setFailure(undefined);
                setKeyAction("enter");
              }}
            >
              {stored ? "Replace" : "Add"}
            </Button>
            {stored && (
              <Button
                aria-label="Remove key"
                disabled={locked}
                onClick={() => {
                  setFailure(undefined);
                  setModels(undefined);
                  setKeyAction("remove");
                }}
              >
                Remove
              </Button>
            )}
          </>
        )}
      </div>
      <p className="text-small text-muted">
        {kind === "anthropic" ? "Required for Anthropic." : "Optional for OpenAI-compatible APIs."}{" "}
        Stored on {name}. {keyAction === "enter" && "Check uses this key once without saving it."}
        {keyAction === "checked" && "Enter the key again to save it."}
        {keyAction === "remove" && "Save to remove the key."}
      </p>
      {keyAction === "enter" && (
        <Input
          ref={keyField}
          type="password"
          autoComplete="new-password"
          aria-label="API key"
          readOnly={locked}
        />
      )}
      <div className="flex items-center gap-2">
        <Button disabled={locked || !!addressError} onClick={() => void check()}>
          Check
        </Button>
        <span role="status" className="text-small text-muted">
          {busy === "check"
            ? "Checking…"
            : models
              ? `Connection checked. ${models.length} ${models.length === 1 ? "model" : "models"} found.`
              : "Check to list models."}
        </span>
      </div>
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">
          Model
          <Input
            value={model}
            onValueChange={setModel}
            disabled={locked}
            placeholder="Enter a model ID"
          />
        </label>
        {!!models?.length && (
          <div className="w-2/5">
            <SearchSelect
              aria-label="Checked models"
              disabled={locked}
              placeholder="Choose a model"
              value={models.includes(model) ? model : null}
              items={models.map((value) => ({ value, label: value }))}
              onValueChange={setModel}
            />
          </div>
        )}
      </div>
      {model && !modelValid && (
        <p role="alert" className="text-small text-error">
          Use 1 to 256 characters without spaces or control characters.
        </p>
      )}
      {(failure || reconnected) && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {reconnected ? "The connection changed. Reopen the form." : failure}
        </p>
      )}
      {confirm && (
        <p role="alert" className="text-small text-error">
          {confirm === "delete"
            ? `Remove this connection? This also deletes its key on ${name}.`
            : `Changing the kind or address deletes the saved key on ${name}. Save changes?`}
        </p>
      )}
    </Dialog>
  );
}
