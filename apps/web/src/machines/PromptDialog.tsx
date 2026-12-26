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
  "host-key": "First connection",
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

function FirstConnection({
  name,
  text,
  fingerprint,
}: {
  name: string;
  text: string;
  fingerprint: string;
}) {
  return (
    <>
      <p>
        This app remembers the computer from now on, and warns you if it ever changes. Is it your
        own computer, on your own network? Then it is fine to go on.
      </p>
      <details>
        <summary className="text-muted">How to check</summary>
        <div className="mt-2 flex flex-col gap-2">
          <p>
            The computer shows this app a fingerprint. It is the right computer when the same
            fingerprint is on {name} itself:
          </p>
          <p className="font-code [overflow-wrap:anywhere]">{fingerprint}</p>
          <p>To see it there, run this in a terminal:</p>
          <p className="font-code [overflow-wrap:anywhere]">
            for key in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf $key; done
          </p>
          <p className="whitespace-pre-wrap text-small text-muted [overflow-wrap:anywhere]">
            {text}
          </p>
        </div>
      </details>
    </>
  );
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
      title={`${titles[kind]} ${kind === "host-key" ? "to" : "for"} ${name}`}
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
      {prompt.kind === "host-key" ? (
        <FirstConnection name={name} text={text} fingerprint={prompt.fingerprint} />
      ) : (
        <>
          <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
        </>
      )}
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
          Enter the answer again on one line. If you pasted it, check for hidden characters. Use at
          most 1,022 bytes and no null characters. The encoded reply must fit in 4 KiB.
        </p>
      ) : null}
    </Dialog>
  );
}
