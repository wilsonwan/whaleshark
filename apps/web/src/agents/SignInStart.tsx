import { useState } from "react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { checkPaste } from "./RunInput";

export interface CommonProvider {
  id: string;
  name: string;
  apiKey?: true;
}

export function CommonProviders({
  providers,
  disabled,
  choose,
}: {
  providers: readonly CommonProvider[];
  disabled: boolean;
  choose: (id: string) => void;
}) {
  return (
    <div role="group" aria-label="Providers" className="flex flex-col gap-2">
      {providers.map(({ id, name }) => (
        <Button key={id} disabled={disabled} onClick={() => choose(id)}>
          {name}
        </Button>
      ))}
    </div>
  );
}

/** Which provider to sign in to, for an agent that works with several. A press starts it. */
export function ProviderChoice({
  common,
  disabled,
  valid,
  choose,
}: {
  common: readonly CommonProvider[];
  disabled: boolean;
  valid: (id: string) => boolean;
  choose: (id: string) => void;
}) {
  const [other, setOther] = useState("");
  return (
    <>
      <p>Which provider do you use?</p>
      <CommonProviders providers={common} disabled={disabled} choose={choose} />
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid(other) && !disabled) choose(other);
        }}
      >
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          Another provider
          <Input
            placeholder="Its ID, such as mistral"
            value={other}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            onPaste={checkPaste}
            onChange={(event) => setOther(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={disabled || !valid(other)}>
          Continue
        </Button>
      </form>
    </>
  );
}
