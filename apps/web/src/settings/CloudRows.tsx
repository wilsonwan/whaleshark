import { cloudKeySchema, type KeySharing } from "@whaleshark/protocol";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { revealSetting } from "./reveal";
import { SettingsRow } from "./SettingsGroup";

/** What a service says of its key. */
interface KeyState {
  keySet: boolean;
  keySharing?: KeySharing | undefined;
}

export const hasOwnKey = ({ keySet, keySharing }: KeyState) => keySet && keySharing !== "borrowed";

const features = { dictation: "Dictation", readAloud: "Read aloud" };
type Feature = keyof typeof features;

function keyLine(name: string, machine: string, state: KeyState, other: Feature) {
  if (!state.keySet) return `No key yet. Add a key to use ${name}.`;
  if (state.keySharing === "borrowed") return `Uses the key from ${features[other].toLowerCase()}`;
  const saved = `Key saved on ${machine}`;
  return state.keySharing === "lent" ? `${saved}. ${features[other]} uses it too.` : saved;
}

export function KeyRow({
  name,
  machine,
  state,
  other,
  pending,
  failure,
  onAdd,
  onRemove,
}: {
  /** The service's. */
  name: string;
  machine: string;
  state: KeyState;
  /** The feature that may share the key. */
  other: Feature;
  pending: boolean;
  failure?: string | null | undefined;
  onAdd: (opener: HTMLElement) => void;
  onRemove: (opener: HTMLElement) => void;
}) {
  const own = hasOwnKey(state);
  return (
    <SettingsRow
      name="Key"
      description={keyLine(name, machine, state, other)}
      failure={failure ?? null}
      control={() => (
        <div className="flex gap-2">
          <Button
            focusableWhenDisabled
            disabled={pending}
            aria-label={own ? "Replace key" : undefined}
            onClick={(event) => onAdd(event.currentTarget)}
          >
            {own ? "Replace" : state.keySet ? "Add separate key" : "Add key"}
          </Button>
          {own && (
            <Button
              focusableWhenDisabled
              disabled={pending}
              aria-label="Remove key"
              onClick={(event) => onRemove(event.currentTarget)}
            >
              Remove
            </Button>
          )}
        </div>
      )}
    />
  );
}

export function ConsentRow({
  consented,
  ready,
  pending,
  failure,
  onAllow,
  onWithdraw,
}: {
  consented: boolean;
  /** Whether there is something to allow. */
  ready: boolean;
  pending: boolean;
  failure?: string | null | undefined;
  onAllow: (opener: HTMLElement) => void;
  onWithdraw: () => void;
}) {
  return (
    <SettingsRow
      name="Consent"
      description={consented ? "Allowed" : "Not allowed"}
      failure={failure ?? null}
      control={() =>
        consented ? (
          <Button focusableWhenDisabled disabled={pending} onClick={onWithdraw}>
            Withdraw
          </Button>
        ) : (
          <Button
            focusableWhenDisabled={pending}
            disabled={pending || !ready}
            onClick={(event) => onAllow(event.currentTarget)}
          >
            Allow…
          </Button>
        )
      }
    />
  );
}

const missingRows = { address: "Address", model: "Model", key: "Key", consent: "Consent" };
export type MissingPart = keyof typeof missingRows;

/** The one thing a service needs next, what happens until it is there, and a way to its row. */
export function MissingLine({
  missing,
  name,
  machine,
  sends,
  until,
}: {
  missing: MissingPart;
  /** The service's. */
  name: string;
  machine: string;
  /** What goes to the service once the person allows it. */
  sends: string;
  until: string;
}) {
  return (
    <>
      <span className="block">
        {missing === "consent"
          ? `You have not allowed sending ${sends} to ${name} yet. Until you do, ${until}.`
          : `${name} has no ${missing} on ${machine} yet. Until it has one, ${until}.`}
      </span>
      <Button
        size="small"
        className="mt-1.5"
        onClick={(event) => {
          const page = event.currentTarget.closest<HTMLElement>("[data-settings-page]");
          revealSetting(() => page, missingRows[missing]);
        }}
      >
        Set it up
      </Button>
    </>
  );
}

/** Asks for a key, for consent, or before a key goes. */
export function CloudDialog({
  kind,
  name,
  question,
  machine,
  state,
  other,
  close,
  submit,
  opener,
  children,
}: {
  kind: "key" | "remove" | "consent";
  /** The service's. */
  name: string;
  /** Asks for consent. */
  question: string;
  machine: string;
  state: KeyState;
  /** The feature that may share the key. */
  other: Feature;
  close: () => void;
  submit: (key?: string) => void;
  opener: HTMLElement | null;
  /** What consent means. */
  children: ReactNode;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const clearOnDismiss = useCallback((field: HTMLInputElement | null) => {
    password.current = field;
    if (field)
      return () => {
        field.value = "";
      };
  }, []);
  const [invalid, setInvalid] = useState(false);
  const consent = kind === "consent";
  const setting = kind === "key";
  const title = consent
    ? question
    : setting
      ? `${hasOwnKey(state) ? "Replace" : "Add"} the ${name} key`
      : `Remove the ${name} key from ${machine}?`;
  function confirm() {
    if (!setting) return submit();
    const field = password.current!;
    const key = field.value.trim();
    field.value = "";
    if (!cloudKeySchema.safeParse(key).success) {
      setInvalid(true);
      field.focus();
      return;
    }
    submit(key);
  }
  return (
    <Dialog
      open
      title={title}
      initialFocus={setting ? password : cancel}
      finalFocus={() => opener}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <Button ref={cancel} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={confirm}>
            {consent ? "Allow" : setting ? "Save" : "Remove"}
          </Button>
        </>
      }
    >
      {setting && (
        <>
          <label>
            API key
            <Input
              type="password"
              ref={clearOnDismiss}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalid}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  confirm();
                }
              }}
            />
          </label>
          {invalid && (
            <p role="alert" className="text-error">
              Use up to 1,024 plain characters without spaces.
            </p>
          )}
        </>
      )}
      {kind === "remove" && state.keySharing === "lent" && (
        <p>
          {features[other]} uses this key too. Without it, neither can use {name} on {machine}.
        </p>
      )}
      {kind === "remove" && state.keySharing === "separate" && (
        <p>The key from {features[other].toLowerCase()} is used from then on.</p>
      )}
      {consent && children}
    </Dialog>
  );
}
