import { useDesktop } from "../connection";
import { localMachine, useLinux } from "../desktop";
import { inSentence, useMachineName } from "../machines";

/** The source's computer, and where a command for it has to be typed, as they read inside a sentence. */
export function usePlaces(machine: string | undefined) {
  const name = inSentence(useMachineName() ?? "this computer");
  const { linux } = useDesktop();
  const { systems, chosen } = useLinux(linux);
  if (machine !== localMachine) return { computer: name, terminal: name };
  const system = systems.find(({ id }) => id === chosen)?.name ?? "Linux";
  return { computer: "this computer", terminal: linux ? system : "this computer" };
}
