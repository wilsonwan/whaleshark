import { useState, useSyncExternalStore } from "react";
import { Button } from "../ui/Button";
import { ConnectDialog } from "./ConnectDialog";
import { useOtherComputers } from "./context";

const never = () => () => {};

export function PairAgain({ machine }: { machine: string }) {
  const others = useOtherComputers();
  const computer = useSyncExternalStore(others?.subscribe ?? never, () => others?.saved(machine));
  const [asking, setAsking] = useState(false);
  if (!computer || computer.closed) return null;
  return (
    <div>
      <Button onClick={() => setAsking(true)}>Pair again</Button>
      {asking ? (
        <ConnectDialog
          computers={[computer]}
          savedMachine={machine}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </div>
  );
}
