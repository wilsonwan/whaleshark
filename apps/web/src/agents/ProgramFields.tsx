import { acpCommand } from "@whaleshark/protocol";
import { useState } from "react";
import { Input } from "../ui/Input";

export function useProgram() {
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [checked, check] = useState(false);
  const program = { command: command.trim(), args: args ? args.split("\n") : [] };
  const invalidCommand =
    !acpCommand.shape.command.safeParse(program.command).success ||
    (/[\\/]/.test(program.command) && !/^(?:\/|[A-Za-z]:[\\/])/.test(program.command));
  const invalidArgs = !acpCommand.shape.args.safeParse(program.args).success;
  return {
    checked,
    validate() {
      check(true);
      return !invalidCommand && !invalidArgs ? program : undefined;
    },
    fields: (
      <>
        <label>
          Command
          <Input mono value={command} onChange={(e) => setCommand(e.target.value)} />
        </label>
        {checked && invalidCommand && (
          <p role="alert">Enter a program name or absolute path of up to 4,096 characters.</p>
        )}
        <label>
          Arguments
          <textarea
            className="block w-full rounded-row bg-control p-2 font-code"
            placeholder="One argument per line"
            value={args}
            onChange={(e) => setArgs(e.target.value)}
          />
        </label>
        {checked && invalidArgs && (
          <p role="alert">Enter up to 64 arguments of up to 4,096 characters each, one per line.</p>
        )}
      </>
    ),
  };
}
