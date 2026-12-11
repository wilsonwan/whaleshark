import { SessionModePicker } from "../permissions/ModePicker";
import type { Session } from "../sessions/model";
import { ContextMeter } from "./ContextMeter";
import { SessionModelPickers } from "./ModelPickers";

/**
  The line below a session's composer: the permission mode picker, the model and thinking
  pickers, and at the right end the context meter. Each shows only when it has something to say.
*/
export function AgentLine({ session }: { session: Session }) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 pt-1.5 empty:hidden">
      <SessionModePicker session={session} />
      <SessionModelPickers session={session} />
      <ContextMeter session={session} />
    </div>
  );
}
