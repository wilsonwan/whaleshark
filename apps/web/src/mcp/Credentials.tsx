import { mcpSecretSchema, type McpServer, type Params } from "@whaleshark/protocol";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Input } from "../ui/Input";
import { Button } from "../ui/Button";
import type { Change } from "./source";

export type Credential =
  | Omit<Extract<Params<"mcp.setSecret">, { kind: "env" | "header" }>, "value">
  | { id: string; kind: "oauth"; name: "clientSecret" };

export function credentialLabel(key: Credential) {
  const kind = { env: "Environment variable", header: "HTTP header", oauth: "OAuth client secret" };
  return kind[key.kind] + " " + key.name;
}

export function credentials({ id, transport: t }: McpServer) {
  const keys: Array<{ key: Credential; set: boolean }> = [];
  if (t.kind === "command") {
    for (const { name, set } of t.secretEnv) keys.push({ key: { id, kind: "env", name }, set });
  } else {
    for (const { name, set } of t.secretHeaders)
      keys.push({ key: { id, kind: "header", name }, set });
    if (t.auth === "oauth" && t.clientId)
      keys.push({ key: { id, kind: "oauth", name: "clientSecret" }, set: !!t.clientSecretSet });
  }
  return keys;
}

export function signInProblem(t: McpServer["transport"]) {
  if (t.kind !== "http" || t.auth !== "oauth") return "Save an OAuth server first.";
  if (!t.url.startsWith("https:")) return "Sign-in requires HTTPS.";
  if (t.secretHeaders.some((h) => h.name.toLowerCase() === "authorization"))
    return "Remove the secret Authorization header before signing in.";
}

export function Password({
  credential,
  send,
  busy,
}: {
  credential: Credential;
  send: (change: Change) => void;
  busy: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [version, replace] = useState(0);
  const [invalid, mark] = useState(false);
  const [trimmed, note] = useState(false);
  const feedback = useId();
  useLayoutEffect(() => {
    const input = field.current!;
    return () => {
      input.value = "";
    };
  }, [version]);
  function submit() {
    const input = field.current!;
    if (busy || invalid || !mcpSecretSchema.safeParse(input.value).success) {
      mark(true);
      return;
    }
    const value = input.value;
    input.value = "";
    note(false);
    replace((v) => v + 1);
    send({ method: "mcp.setSecret", params: { ...credential, value } });
  }
  function insert(raw: string) {
    let end = raw.length;
    while (end && (raw[end - 1] === "\n" || raw[end - 1] === "\r")) end--;
    const text = raw.slice(0, end);
    note(false);
    const input = field.current!;
    const start = input.selectionStart ?? 0;
    const next =
      input.value.slice(0, start) +
      text +
      input.value.slice(input.selectionEnd ?? input.value.length);
    if (!text || !mcpSecretSchema.safeParse(next).success) {
      mark(true);
      return;
    }
    note(end !== raw.length);
    input.value = next;
    input.setSelectionRange(start + text.length, start + text.length);
    mark(false);
  }
  return (
    <>
      <Input
        key={version}
        ref={field}
        aria-label={credentialLabel(credential)}
        type="password"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        disabled={busy}
        aria-invalid={invalid}
        aria-describedby={feedback}
        onPaste={(e) => {
          e.preventDefault();
          insert(e.clipboardData.getData("text/plain"));
        }}
        onDrop={(e) => {
          e.preventDefault();
          insert(e.dataTransfer.getData("text/plain"));
        }}
        onCopy={(e) => e.preventDefault()}
        onCut={(e) => e.preventDefault()}
        onChange={(e) => {
          note(false);
          mark(!mcpSecretSchema.safeParse(e.target.value).success);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <p id={feedback} role={invalid ? "alert" : "status"}>
        {trimmed && "The line break at the end was left out. "}
        {invalid && "Invalid credential. "}Enter one non-empty value up to 16 KiB of UTF-8, without
        line breaks.{" "}
        {credential.kind !== "oauth" &&
          "Fewer than four characters prevent relay because the value cannot be screened reliably."}
        {credential.kind === "header" && " Use printable ASCII without leading or trailing spaces."}
      </p>
      <Button disabled={busy} onClick={submit}>
        Save credential
      </Button>
    </>
  );
}
