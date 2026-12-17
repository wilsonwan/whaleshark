import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopPrompts, Prompt } from "../desktop/desktop";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { useMachines } from "./context";

const titles = {
  password: "Password",
  passphrase: "Passphrase",
  question: "Question",
  confirm: "Confirm",
  information: "Information",
  "host-key": "New host key",
  tailscale: "Tailscale asks you to sign in",
};

export function PromptDialog({ prompts }: { prompts: DesktopPrompts }) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const { machines } = useMachines();
  useEffect(() => prompts.onPrompt(setPrompt), [prompts]);
  const machine = machines.find((m) => m.id === prompt?.machine);
  return prompt && machine ? (
    <Question key={prompt.id} prompt={prompt} name={machine.name} prompts={prompts} />
  ) : null;
}

function Question({
  prompt,
  name,
  prompts,
}: {
  prompt: Prompt;
  name: string;
  prompts: DesktopPrompts;
}) {
  const { machine, id, kind, text } = prompt;
  const input = useRef<HTMLInputElement>(null);
  const bindInput = useCallback((node: HTMLInputElement | null) => {
    input.current = node;
    if (node)
      return () => {
        node.value = "";
        input.current = null;
      };
  }, []);
  const [invalid, setInvalid] = useState(false);
  const typed = kind === "password" || kind === "question" || kind === "passphrase";
  const path = kind === "passphrase" && /passphrase for key ['"]?(.+?)['"]?:\s*$/i.exec(text)?.[1];
  const clear = () => {
    if (input.current) input.current.value = "";
  };
  const cancel = () => {
    clear();
    prompts.cancel(machine, id);
  };
  const submit = () => {
    const value = input.current?.value;
    clear();
    if (invalid || value === undefined) return;
    const encoder = new TextEncoder();
    if (
      /[\0\r\n]|\p{Cs}/u.test(value) ||
      encoder.encode(value).length > 1022 ||
      encoder.encode(JSON.stringify({ answer: value }) + "\n").length > 4096
    ) {
      setInvalid(true);
      return;
    }
    prompts.answer(machine, id, value);
  };
  return (
    <Dialog
      open
      title={`${titles[kind]} for ${name}`}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      footer={
        <>
          <Button onClick={cancel}>{kind === "confirm" ? "Deny" : "Cancel"}</Button>
          {typed ? (
            <Button variant="primary" onClick={submit}>
              Continue
            </Button>
          ) : null}
          {kind === "host-key" ? (
            <Button variant="primary" onClick={() => prompts.answer(machine, id, "yes")}>
              Trust and connect
            </Button>
          ) : null}
          {kind === "confirm" ? (
            <Button variant="primary" onClick={() => prompts.answer(machine, id, "")}>
              Allow
            </Button>
          ) : null}
          {kind === "tailscale" ? (
            <Button variant="primary" onClick={() => prompts.openInBrowser(machine, id)}>
              Open in browser
            </Button>
          ) : null}
        </>
      }
    >
      <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
      {prompt.kind === "host-key" ? (
        <>
          <p className="font-code [overflow-wrap:anywhere]">{prompt.fingerprint}</p>
          <p>Check that this fingerprint matches the one on {name} before you trust it.</p>
        </>
      ) : null}
      {path ? (
        <p className="[overflow-wrap:anywhere]">
          Unlock the key {Array.from(path).slice(0, 200).join("")}.
        </p>
      ) : null}
      {typed ? (
        <Input
          type="password"
          ref={bindInput}
          autoComplete="off"
          spellCheck={false}
          aria-label={`Answer for ${name}`}
          onInput={() => setInvalid(false)}
          onPaste={(event) => {
            if (/[\0\r\n]/.test(event.clipboardData.getData("text/plain"))) {
              event.preventDefault();
              clear();
              setInvalid(true);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
      ) : null}
      {invalid ? (
        <p role="alert" className="text-error">
          Use one line of at most 1,022 bytes, without a NUL character. The encoded reply must fit
          in 4 KiB.
        </p>
      ) : null}
    </Dialog>
  );
}
