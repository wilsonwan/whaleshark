import { Autocomplete } from "@base-ui/react/autocomplete";
import {
  cloudKeySchema,
  titleEndpointSchema,
  titleModelSchema,
  type TitleApi,
} from "@whaleshark/protocol";
import { useCallback, useRef, useState } from "react";
import { plainText } from "../git/paths";
import { hasFeature, type ApiStatus, type SessionSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import type { SettingsTarget } from "./scope";
import { SettingsRow } from "./SettingsGroup";

interface ConnectionProps {
  target: SettingsTarget;
  status: ApiStatus;
  refresh: () => void;
}

type Endpoint = Pick<TitleApi, "kind" | "address">;
const removedKeys = new WeakMap<SessionSource, Endpoint>();
const keyRemoved = "Changing the connection deleted the saved key. Add it again if needed.";
const needsKey = "Anthropic needs a key.";
const partialSave =
  "The connection was saved, but the key was not. Reopen the connection and add the key again.";

export function TitleConnection({
  target,
  many,
  status,
  refresh,
}: ConnectionProps & {
  /** Whether other computers are chosen too, which this setting is not for. */
  many: boolean;
}) {
  const [open, setOpen] = useState(false);
  const saved = target.settings?.titleApi;
  const keySet = status?.ok && status.value.keySet;
  const notice = removedKeys.get(target.source);
  const removed = !!saved && notice?.kind === saved.kind && notice.address === saved.address;
  return (
    <SettingsRow
      name="Model by API key"
      description={
        <span className="block wrap-anywhere">
          {many && `${target.name} only. `}
          {saved
            ? `${plainText(saved.model)} at ${saved.address}.`
            : "A shared connection for session titles, Git writing and dictation."}{" "}
          {saved &&
            status?.ok &&
            (keySet ? (
              "Key set."
            ) : removed ? (
              <span role="status">{keyRemoved}</span>
            ) : saved.kind === "anthropic" ? (
              "Key not set. Add a key to use Anthropic."
            ) : (
              "Key not set."
            ))}
        </span>
      }
      failure={status?.ok === false ? "Could not read the model API settings." : undefined}
      control={() => (
        <>
          {status?.ok === false ? (
            <Button onClick={refresh}>Try again</Button>
          ) : (
            <Button disabled={!status} onClick={() => setOpen(true)}>
              {saved ? "Edit…" : "Set up…"}
            </Button>
          )}
          {open && (
            <ConnectionForm
              target={target}
              removed={removed && !keySet}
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
  removed: boolean;
  keySet: boolean;
  ready: boolean;
  close: () => void;
}

function ConnectionForm({ target, keySet, ready, close, refresh, removed }: FormProps) {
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
  const [keyAction, setKeyAction] = useState<"enter" | "remove">();
  const [typed, setTyped] = useState(false);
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
  const addressError = titleEndpointSchema.safeParse(endpoint).error?.issues[0]?.message;
  const modelValid = titleModelSchema.safeParse(model).success;
  const stored = keySet && !changed;
  const missing =
    kind === "anthropic" &&
    !(stored && keyAction !== "remove") &&
    !(keyAction === "enter" && typed);
  const dirty = changed || model !== saved?.model || !!keyAction;
  const canSave =
    dirty &&
    !addressError &&
    modelValid &&
    (keyAction !== "enter" || typed) &&
    (!missing || keyAction === "remove" || (changed && keySet));
  const reconnected = initialConnection !== connection;
  const locked = !!busy || !!confirm || reconnected;

  function changeEndpoint(nextKind: TitleApi["kind"], nextAddress: string) {
    setKind(nextKind);
    setAddress(nextAddress);
    setTyped(false);
    setModels(undefined);
    setResponse(undefined);
    setFailure(undefined);
    setKeyAction(undefined);
  }

  function validKey() {
    if (keyAction !== "enter" || cloudKeySchema.safeParse(password.current?.value.trim()).success)
      return true;
    setFailure("Use up to 1,024 plain characters without spaces.");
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

  const [response, setResponse] = useState<string>();
  async function check(generate = false) {
    if (!validKey()) return;
    setFailure(undefined);
    setModels(undefined);
    setResponse(undefined);
    setBusy("check");
    const key = keyAction === "remove" ? null : password.current?.value.trim();
    try {
      const reply = await source.checkTitleApi({
        endpoint,
        key,
        ...(generate && { model }),
      });
      if (reply.ok && generate) {
        if (reply.value.respondingModel) setResponse(plainText(reply.value.respondingModel));
        else setFailure("The model did not confirm generation.");
      } else if (reply.ok) setModels([...new Set(reply.value.models)]);
      else
        setFailure(
          key && reply.failure.message.includes(key)
            ? "Could not check the model API."
            : plainText(reply.failure.message),
        );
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
    let connectionSaved = false;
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
        connectionSaved = true;
        if (confirm === "change") removedKeys.set(source, endpoint);
        else removedKeys.delete(source);
      }
      if (!remove && keyAction) {
        const message = connectionSaved
          ? partialSave
          : "Could not change the key. Check the saved connection and try again.";
        if (source.getConnection() !== initialConnection) return setFailure(message);
        const key = takeKey();
        setTyped(false);
        setKeyAction(undefined);
        if (keyAction === "enter" && !key) return setFailure(message);
        const result =
          keyAction === "remove"
            ? await source.removeTitleKey()
            : await source.setTitleKey({ ...endpoint, key: key! });
        if (!result.ok) return setFailure(message);
        removedKeys.delete(source);
      }
      close();
    } catch {
      setFailure(
        connectionSaved
          ? partialSave
          : "Could not confirm the change. Check the connection before trying again.",
      );
    } finally {
      refresh();
      setBusy(undefined);
    }
  }

  return (
    <Dialog
      open
      title={`Model by API key on ${name}`}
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
            disabled={!!busy || !ready || reconnected || (confirm !== "delete" && !canSave)}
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
        When it writes the titles, session text for titles, branch names, pull request text and
        dictation clean-up is sent to {!address || addressError ? "the address below" : address}.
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
        <div className="mr-auto">
          Key {stored && keyAction !== "remove" ? "set" : "not set"}
          {(missing || failure === needsKey) && (
            <p role={failure === needsKey ? "alert" : "status"} className="text-small text-error">
              {needsKey}
            </p>
          )}
          {removed && (
            <p role="status" className="text-small text-muted">
              {keyRemoved}
            </p>
          )}
        </div>
        {keyAction === "enter" || keyAction === "remove" ? (
          <Button
            disabled={locked}
            onClick={() => {
              setFailure(undefined);
              setModels(undefined);
              setResponse(undefined);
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
                setTyped(false);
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
                  setResponse(undefined);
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
        {kind === "anthropic"
          ? !missing && "Required for Anthropic."
          : "Some providers need a key. Local servers often do not."}{" "}
        Stored on {name}. {keyAction === "enter" && "Check tries the key without saving it."}
        {keyAction === "remove" && "Save to remove the key."}
      </p>
      {keyAction === "enter" && (
        <Input
          ref={keyField}
          type="password"
          autoComplete="new-password"
          aria-label="API key"
          readOnly={locked}
          onChange={(event) => {
            setTyped(!!event.currentTarget.value.trim());
            setFailure(undefined);
            setModels(undefined);
            setResponse(undefined);
          }}
        />
      )}
      <div className="flex items-center gap-2">
        <Button disabled={locked || !!addressError} onClick={() => void check()}>
          Check
        </Button>
        {hasFeature(connection, "short-text-writers") && (
          <Button
            disabled={locked || !!addressError || !modelValid || missing}
            onClick={() => void check(true)}
          >
            Test
          </Button>
        )}
        <span role="status" className="text-small text-muted">
          {response
            ? response + " responded."
            : busy === "check"
              ? "Checking…"
              : models
                ? `Connection checked. ${models.length} ${models.length === 1 ? "model" : "models"} found.`
                : "Check to list models."}
        </span>
      </div>
      <ModelInput
        models={models}
        model={model}
        setModel={(next) => {
          setModel(next);
          setResponse(undefined);
        }}
        locked={locked}
      />
      {model && !modelValid && (
        <p role="alert" className="text-small text-error">
          Use 1 to 256 characters without spaces or control characters.
        </p>
      )}
      {((failure && failure !== needsKey) || reconnected) && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure ?? "The connection changed. Reopen the form."}
        </p>
      )}
      {confirm && (
        <p role="alert" className="text-small text-error">
          {confirm === "delete"
            ? `Remove this connection? This also deletes its key on ${name}.`
            : `Changing the kind or address deletes the saved key on ${name}.${missing ? " Anthropic cannot write titles without a key." : ""} Save changes?`}
        </p>
      )}
    </Dialog>
  );
}

export function ModelInput({
  model,
  setModel,
  models,
  locked,
}: {
  model: string;
  setModel: (id: string) => void;
  models?: string[];
  locked: boolean;
}) {
  return (
    <Autocomplete.Root
      items={models ?? []}
      value={model}
      onValueChange={setModel}
      disabled={locked}
      openOnInputClick
      limit={100}
    >
      <label>
        Model
        <Autocomplete.Input
          render={<Input />}
          placeholder={models?.length ? "Search models or enter a model ID" : "Enter a model ID"}
        />
      </label>
      {!!models?.length && (
        <Autocomplete.Portal>
          <Autocomplete.Positioner sideOffset={4} className="z-50">
            <Autocomplete.Popup className="floating-layer w-[var(--anchor-width)] rounded-card text-small">
              <Autocomplete.List className="max-h-[min(14rem,var(--available-height))] overflow-y-auto p-1 empty:hidden">
                {(id: string) => (
                  <Autocomplete.Item
                    key={id}
                    value={id}
                    className="rounded-mark px-2 py-1 wrap-anywhere data-highlighted:bg-hover"
                  >
                    {id}
                  </Autocomplete.Item>
                )}
              </Autocomplete.List>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      )}
    </Autocomplete.Root>
  );
}
