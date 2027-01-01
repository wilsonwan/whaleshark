import { envNameSchema, messageSecretsFeature } from "@whaleshark/protocol";
import { useState, useRef, useEffect } from "react";
import { LockKeyhole } from "lucide-react";
import { useConnection, hasFeature, useSource, useFromSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import {
  readKeys,
  reference,
  temporaryLocks,
  valueProblem,
  type ReviewKey,
} from "./message-secrets";
import type { Draft } from "./drafts";

type Batch = {
  owner: Draft;
  rows: (string | ReviewKey)[];
  start: number;
  end: number;
  project?: string;
  editing?: string;
};
export function useSecretReview(
  draft: Draft,
  message: string,
  project: string | undefined,
  insert: (start: number, end: number, text: string) => void,
) {
  const source = useSource();
  const connection = useConnection();
  const supports = hasFeature(connection, messageSecretsFeature);
  const [visible, reveal] = useState(false);
  const [pending, setBatch] = useState<Batch>();
  const batch = pending?.owner === draft ? pending : undefined;
  useEffect(() => {
    const hide = () => reveal(false);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("blur", hide);
      draft.secrets.reviewing = false;
    };
  }, [draft]);
  const [index, select] = useState<number | null>(null);
  const [warning, warn] = useState(false);
  const [saving, save] = useState(false);
  const [error, fail] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const state = draft.secrets;
  const names =
    useFromSource((state) => state?.projects.find((row) => row.id === project)?.env) ?? [];
  const rows = batch?.rows ?? [];
  const keys = rows.filter((row) => typeof row !== "string" && !row.literal) as ReviewKey[];
  const key = index === null ? undefined : keys[index];
  const prior = (k: ReviewKey) => keys.slice(0, keys.indexOf(k)).find((row) => row.name === k.name);
  const existing = (k: ReviewKey) =>
    state.values.some((row) => row.name === k.name && row.name !== batch?.editing);
  const taken = (k: ReviewKey) =>
    !!prior(k) || existing(k) || names.some((row) => row.name === k.name);
  const conflict = (k: ReviewKey) => !!prior(k) || (!k.replace && taken(k) && !k.saved);
  const invalid = (k: ReviewKey) =>
    !envNameSchema.safeParse(k.name).success ||
    !!valueProblem(k.value) ||
    k.name.includes(k.value) ||
    conflict(k) ||
    (k.folder ? !project : !supports);
  const count =
    keys.filter((k) => !k.folder).length +
    state.values.filter((v) => v.name !== batch?.editing && !keys.some((k) => k.name === v.name))
      .length;
  function show(next: number | null) {
    select(next);
    reveal(false);
    warn(false);
    fail("");
  }
  function open(start: number, end: number, text?: string, editing?: string) {
    if (batch || state.busy) return false;
    const found =
      text === undefined
        ? {
            rows: [
              {
                name: editing ?? "",
                value: state.values.find((v) => v.name === editing)?.value ?? "",
                folder: !supports,
              },
            ],
          }
        : readKeys(text, !supports);
    if (!found) return false;
    save(false);
    setBatch({ ...found, owner: draft, start, end, project, editing });
    state.reviewing = true;
    draft.update({});
    show(found.rows.filter((row) => typeof row !== "string").length === 1 ? 0 : null);
    return true;
  }
  function close() {
    if (saving) return;
    state.reviewing = false;
    setBatch(undefined);
    show(null);
    draft.update({});
  }
  function update(next: (string | ReviewKey)[]) {
    if (!batch) return;
    setBatch({ ...batch, rows: next });
    fail("");
  }
  function change(part: Partial<ReviewKey>) {
    update(rows.map((row) => (row === key ? { ...key!, ...part } : row)));
  }
  function remove(k: ReviewKey, literal = false) {
    if (!batch || saving) return;
    const next = literal
      ? rows.map((row) => (row === k ? { ...k, literal: true } : row))
      : rows.filter((row) => row !== k);
    if (!next.some((row) => typeof row !== "string" && !row.literal)) {
      if (next.length || batch.editing)
        insert(
          batch.start,
          batch.end,
          next.map((row) => (typeof row === "string" ? row : row.original)).join("\n"),
        );
      close();
    } else {
      update(next);
      show(null);
    }
  }
  async function protect() {
    if (!batch || saving || count > 8 || keys.some(invalid) || project !== batch.project) return;
    save(true);
    fail("");
    for (const k of keys) {
      if (!k.folder || k.saved || !project) continue;
      const outcome = await source
        .setProjectSecret(project, k.name, k.value, undefined, supports && !k.replace)
        .catch(() => ({ ok: false }));
      if (!state.reviewing) return;
      if (!outcome.ok) {
        save(false);
        show(keys.indexOf(k));
        fail("Could not save the secret. Check the folder and name, then retry.");
        return;
      }
      k.saved = true;
    }
    const text = rows
      .map((row) =>
        typeof row === "string"
          ? row
          : row.literal
            ? row.original
            : reference(row.name, row.folder),
      )
      .join("\n");
    state.values = [
      ...state.values.filter(
        (v) => v.name !== batch.editing && !keys.some((k) => k.name === v.name),
      ),
      ...keys.filter((k) => !k.folder).map(({ name, value }) => ({ name, value })),
    ];
    state.retry = undefined;
    state.reviewing = false;
    save(false);
    setBatch(undefined);
    show(null);
    insert(batch.start, batch.end, text);
  }
  const action = (
    <Button
      variant="primary"
      disabled={saving || keys.some(invalid) || count > 8 || project !== batch?.project}
      onClick={() => void protect()}
    >
      {saving
        ? "Saving…"
        : keys.length === 1 && key
          ? key?.folder
            ? "Store as variable"
            : "Add secret"
          : `Protect all (${keys.length})`}
    </Button>
  );
  const chips = (
    <div className="flex flex-wrap items-center gap-1 empty:hidden">
      {state.values.map(({ name }) => (
        <Button
          size="small"
          key={name}
          disabled={state.busy}
          icon={<LockKeyhole className="text-green-600" />}
          onClick={() => {
            const start = temporaryLocks(message).get(name);
            if (start !== undefined) open(start, start + reference(name).length, undefined, name);
          }}
        >
          {name}
        </Button>
      ))}
      {keys.map((k, i) => (
        <Button
          key={i}
          size="small"
          disabled={saving}
          className={conflict(k) ? "bg-amber-100 text-amber-900" : ""}
          onClick={() => show(i)}
        >
          {k.name || "Secret"}
          {conflict(k) ? " · duplicate" : ""}
        </Button>
      ))}
      {batch && index === null && (
        <>
          {action}
          <Button onClick={close} disabled={saving}>
            Cancel
          </Button>
        </>
      )}
      {keys.some(conflict) && (
        <span className="text-small text-amber-700">
          Choose which value to keep or rename the duplicate.
        </span>
      )}
      {count > 8 && <span>Send at most eight temporary secrets.</span>}
    </div>
  );
  const problem = key && valueProblem(key.value);
  const dialog = (
    <Dialog
      size="secret"
      open={!!key}
      initialFocus={input}
      title={key?.original ? "That looks like a key" : "Add secret"}
      onOpenChange={(v) => {
        if (!v && !saving) {
          if (keys.length > 1) show(null);
          else close();
        }
      }}
    >
      {key && (
        <div className="flex flex-col gap-3" key={index}>
          <div className="flex items-center gap-2">
            <Input
              mono
              ref={input}
              aria-label="Secret value"
              type={visible ? "text" : "password"}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={saving || key.saved}
              value={key.value}
              onChange={(e) => change({ value: e.target.value, mask: undefined })}
              onPaste={(e) => {
                if (/[\r\n]/.test(e.clipboardData.getData("text/plain"))) {
                  e.preventDefault();
                  fail("Enter one line only.");
                }
              }}
              onDrop={(e) => e.preventDefault()}
            />
            <Button onClick={() => reveal(!visible)}>{visible ? "Hide" : "Show"}</Button>
          </div>
          {key.mask && <code aria-label="Key">{key.mask}</code>}
          {problem && <p className="text-small text-error">{problem}</p>}
          <label>
            Variable name
            <Input
              value={key.name}
              disabled={saving || key.saved}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => change({ name: e.target.value, replace: false })}
            />
          </label>
          {!envNameSchema.safeParse(key.name).success && (
            <p>
              Use 1–128 ASCII letters, digits or underscores. Start with a letter or underscore.
            </p>
          )}
          {key.value && key.name.includes(key.value) && <p>Keep the value out of the name.</p>}
          <label>
            <input
              type="radio"
              checked={!key.folder}
              disabled={!supports || saving || key.saved}
              onChange={() => change({ folder: false, replace: false })}
            />{" "}
            24 hours
          </label>
          <label>
            <input
              type="radio"
              checked={key.folder}
              disabled={!project || saving || key.saved}
              onChange={() => change({ folder: true, replace: false })}
            />{" "}
            Keep for this folder
          </label>
          <p className="text-small text-muted">
            {!supports ? "Update the server for 24-hour secrets. " : ""}
            {key.folder
              ? "A private variable on the server is available to subsequent agent runs throughout this folder until withdrawn."
              : "This session’s commands can read a private file on the server for 24 hours after sending. Send when connected and idle."}
            {!project ? " Select a folder to keep a secret." : ""}
          </p>
          {conflict(key) && (
            <div className="rounded-row bg-amber-100 p-2 text-amber-900">
              {key.name} is already set. Rename the new one or choose a value.
              <Button onClick={() => remove(key)}>Keep earlier</Button>
              <Button
                onClick={() => {
                  const old = prior(key);
                  if (old) {
                    update(rows.filter((row) => row !== old));
                    show((index ?? 1) - 1);
                  } else change({ replace: true });
                }}
              >
                Replace
              </Button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {warning ? (
            <>
              <p>The literal value can remain in the draft and conversation.</p>
              <Button variant="danger" onClick={() => remove(key, true)}>
                Paste literal value
              </Button>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              {key.original && !key.saved && (
                <Button disabled={saving} onClick={() => warn(true)}>
                  Paste as is
                </Button>
              )}
              {(key.original || batch?.editing) && (
                <Button disabled={saving} onClick={() => remove(key)}>
                  Remove
                </Button>
              )}
              <Button disabled={saving} onClick={() => (keys.length > 1 ? show(null) : close())}>
                {keys.length > 1 ? "Done" : "Cancel"}
              </Button>
              {action}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
  return { open, chips, dialog };
}
