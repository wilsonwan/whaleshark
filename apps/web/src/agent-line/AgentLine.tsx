import { SessionModePicker } from "../permissions/ModePicker";
import type { Session } from "../sessions/model";
import { ContextMeter } from "./ContextMeter";
import { SessionModelPickers } from "./ModelPickers";

export function AgentLine({ session }: { session: Session }) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 pt-1.5 empty:hidden">
      <SessionModePicker session={session} />
      <SessionModelPickers session={session} />
      <ContextMeter session={session} />
    </div>
  );
}
