import type { Session } from "../sessions/model";
import { AgentPicker } from "./AgentPicker";
import { ContextMeter } from "./ContextMeter";

export function AgentLine({ session }: { session: Session }) {
  return (
    <div className="flex items-center justify-end gap-1 pt-1">
      <AgentPicker session={session} />
      <ContextMeter key={session.agent} session={session} />
    </div>
  );
}
