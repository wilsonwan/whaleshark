import { useId, useState } from "react";
import { phoneAddress, type PhonePairing } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { CodeField } from "../ui/CodeField";
import { Input } from "../ui/Input";
import type { DevicePort } from "./source";

const codeLength = 6;
type Step = Exclude<PhonePairing, "connected"> | "code";

const askFor: Record<Exclude<Step, "code">, string> = {
  "not-found": "The phone was not found. Type the address that it shows under the code.",
  paired: "Paired. Now type the address that the page “Wireless debugging” shows.",
};

/** Takes the code that a phone shows, and the addresses that the computer does not find itself. */
export function PairPhone({ port, done }: { port: DevicePort; done: () => void }) {
  const [step, setStep] = useState<Step>("code");
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const addressId = useId();
  const typed = address.trim();
  const isAddress = phoneAddress.test(typed);

  const pair = async (whole: string, at?: string) => {
    setBusy(true);
    setProblem(undefined);
    const outcome = await port.pair(whole, at);
    setBusy(false);
    if (!outcome.ok) {
      if (at === undefined) setCode("");
      return setProblem(outcome.failure.message);
    }
    const { state } = outcome.value;
    if (state === "connected") return done();
    setStep(state);
    setAddress("");
  };
  const connect = async () => {
    setBusy(true);
    setProblem(undefined);
    const outcome = await port.connect(typed);
    setBusy(false);
    if (outcome.ok) done();
    else setProblem(outcome.failure.message);
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (isBusy || !isAddress) return;
        if (step === "paired") void connect();
        else if (code.length === codeLength) void pair(code, typed);
      }}
    >
      {step !== "paired" && (
        <CodeField
          label="Code"
          length={codeLength}
          value={code}
          readOnly={isBusy}
          onValueChange={(next) => {
            setCode(next);
            setProblem(undefined);
          }}
          onValueComplete={(whole) => {
            if (step === "code") void pair(whole);
          }}
        />
      )}
      {step !== "code" && (
        <>
          <label htmlFor={addressId} className="text-muted">
            {askFor[step]}
          </label>
          <div className="flex items-center gap-2">
            <Input
              key={step}
              id={addressId}
              mono
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="192.168.0.7:37123"
              value={address}
              disabled={isBusy}
              onChange={(event) => {
                setAddress(event.target.value);
                setProblem(undefined);
              }}
            />
            <Button
              type="submit"
              variant="primary"
              className="shrink-0"
              disabled={isBusy || !isAddress || (step !== "paired" && code.length < codeLength)}
            >
              {step === "paired" ? "Connect" : "Pair"}
            </Button>
          </div>
        </>
      )}
      <p role="status" className="text-small text-muted empty:hidden">
        {isBusy && "Looking for the phone…"}
      </p>
      {problem && (
        <p role="alert" className="text-small text-error">
          {problem}
        </p>
      )}
    </form>
  );
}
