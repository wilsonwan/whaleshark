import type { SessionMoveItem } from "@whaleshark/protocol";
import { useState } from "react";
import { openById } from "../missions";
import { useSource } from "../sessions";
import { Revealed } from "../ui/Revealed";
import { moveTarget } from "./move";

export function MoveLine({ item }: { item: SessionMoveItem }) {
  const source = useSource();
  const [missing, setMissing] = useState(false);
  function follow() {
    const state = source.getState();
    const target = state && moveTarget(state, item.computer, item.session);
    if (target) openById(source.forMachine?.(target.machine.id) ?? source, target.id);
    setMissing(!target);
  }
  return (
    <div className="text-center text-small text-muted">
      <button type="button" className="wrap-anywhere hover:underline" onClick={follow}>
        Moved {item.direction} <Revealed controls text={item.name} />
      </button>
      {!item.code && " without code"}
      {missing && <p role="alert">{item.name} is not connected.</p>}
    </div>
  );
}
