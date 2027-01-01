import { useState, type ClipboardEvent } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import type { Run, Setups } from "./runs";
import { validLine } from "./setup";

export function checkPaste(event: ClipboardEvent<HTMLInputElement>) {
  const field = event.currentTarget;
  const text =
    field.value.slice(0, field.selectionStart ?? 0) +
    event.clipboardData.getData("text/plain") +
    field.value.slice(field.selectionEnd ?? 0);
  if (!validLine(text)) event.preventDefault();
}

export function RunInput({
  run,
  setups,
  name,
  machine,
  raw = false,
}: {
  run: Run;
  setups: Setups;
  name: string;
  /** Where an install runs, whose output everyone sees. */
  machine?: string;
  /** Offers to send what is typed without Enter after it. */
  raw?: boolean;
}) {
  const [line, setLine] = useState("");
  const [hide, setHide] = useState(true);
  const [enter, setEnter] = useState(true);
  const canSend = !run.sending && !run.stopping && validLine(line);
  function send() {
    if (!canSend) return;
    void setups.control(run, { text: line, ...(!enter && { raw: true }) });
    setLine("");
  }
  return (
    <>
      {run.summary.action === "install" && (
        <p className="text-small text-muted">
          Every device connected to {machine} sees the output, including anything the installer
          echoes back.
        </p>
      )}
      <div className="flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          Type into {name}
          <Input
            mono
            type={run.apiKey || hide ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            value={line}
            disabled={run.stopping}
            onPaste={checkPaste}
            onChange={(event) => setLine(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (line === "") void setups.control(run, { key: "enter" });
                else send();
              } else if (line === "" && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                event.preventDefault();
                void setups.control(run, { key: event.key === "ArrowUp" ? "up" : "down" });
              }
            }}
          />
        </label>
        <Button disabled={!canSend} onClick={send}>
          Send
        </Button>
      </div>
      {raw && run.summary.action === "signIn" && (
        <div className="flex flex-wrap gap-1">
          {(["up", "down", "left", "right", "tab", "escape", "enter"] as const).map((key) => (
            <Button
              key={key}
              disabled={run.sending || run.stopping}
              onClick={() => void setups.control(run, { key })}
            >
              {key}
            </Button>
          ))}
        </div>
      )}
      {raw && <Switch label="Press Enter after it" checked={enter} onCheckedChange={setEnter} />}
      {run.apiKey ? (
        <p>Enter your API key when {name} prompts you. Output stays hidden after you send it.</p>
      ) : (
        <Switch label="Hide what I type" checked={hide} onCheckedChange={setHide} />
      )}
    </>
  );
}
