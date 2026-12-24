import { commandById, runCommand } from "../commands";
import { Button } from "../ui/Button";
import { comingSoon } from "./coming-soon";

const { name, icon: Icon } = comingSoon.bots;

export function Bots() {
  return (
    <section
      aria-label={name}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center"
    >
      <Icon aria-hidden className="size-8 stroke-[1.5] text-muted" />
      <h1 className="text-title">{name}</h1>
      <p className="max-w-80 text-balance text-muted">
        Bots are not here yet. An automation can start an agent at a set time.
      </p>
      <Button onClick={() => runCommand(commandById("schedules.open"))}>Automations</Button>
    </section>
  );
}
