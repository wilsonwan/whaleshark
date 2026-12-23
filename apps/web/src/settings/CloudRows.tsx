import { cloudKeySchema } from "@whaleshark/protocol";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { SettingsRow } from "./SettingsGroup";

export function KeyRow({
  name,
  machine,
  keySet,
  pending,
  failure,
  onAdd,
  onRemove,
  offered,
}: {
  /** The service's. */
  name: string;
  machine: string;
  keySet: boolean;
  pending: boolean;
  failure?: string | null | undefined;
  onAdd: (opener: HTMLElement) => void;
  onRemove: (opener: HTMLElement) => void;
  /** A key that is there for something else, and can be used here too. */
  offered?: { label: string; line: string; use: (opener: HTMLElement) => void } | undefined;
}) {
  return (
    <SettingsRow
      name="Key"
      description={
        keySet
          ? `Key saved on ${machine}`
          : (offered?.line ?? `No key yet. Add a key to use ${name}.`)
      }
      failure={failure ?? null}
      control={() => (
        <div className="flex gap-2">
          {!keySet && offered && (
            <Button
              focusableWhenDisabled
              disabled={pending}
              onClick={(event) => offered.use(event.currentTarget)}
            >
              {offered.label}
            </Button>
          )}
          <Button
            focusableWhenDisabled
            disabled={pending}
            aria-label={keySet ? "Replace key" : undefined}
            onClick={(event) => onAdd(event.currentTarget)}
          >
            {keySet ? "Replace" : "Add key"}
          </Button>
          {keySet && (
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

/** Asks for a key, for consent, or before a key goes. */
export function CloudDialog({
  kind,
  name,
  question,
  machine,
  keySet,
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
  keySet: boolean;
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
      ? `${keySet ? "Replace" : "Add"} the ${name} key`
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
              Use 1 to 1,024 printable ASCII characters without spaces.
            </p>
          )}
        </>
      )}
      {consent && children}
    </Dialog>
  );
}
