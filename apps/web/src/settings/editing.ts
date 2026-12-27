import {
  createContext,
  useContext,
  useLayoutEffect,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { SessionSource } from "../sessions";

type Drafts = Dispatch<SetStateAction<SessionSource[]>>;
export const EditingComputer = createContext<Drafts | null>(null);

export function useEditingComputer(source: SessionSource | null) {
  const edit = useContext(EditingComputer);
  useLayoutEffect(() => {
    if (!edit || !source) return;
    edit((drafts) => [...drafts, source]);
    return () => edit((drafts) => drafts.toSpliced(drafts.indexOf(source), 1));
  }, [edit, source]);
}
