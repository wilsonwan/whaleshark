import { Fragment } from "react";
import { SessionModePicker } from "../permissions/ModePicker";
import type { Session } from "../sessions/model";
import { AgentPicker } from "./AgentPicker";
import { ContextMeter } from "./ContextMeter";
import { SessionModelPickers } from "./ModelPickers";

export function AgentLine({ session }: { session: Session }) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 pt-1.5 empty:hidden">
      <AgentPicker session={session} />
      <Fragment key={session.agent}>
        <SessionModePicker session={session} />
        <SessionModelPickers session={session} />
        <ContextMeter session={session} />
      </Fragment>
    </div>
  );
}
