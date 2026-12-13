import type { ForgeIssue } from "@whaleshark/protocol";
import { Revealed } from "../ui/Revealed";
import type { Draft, Form } from "./draft";
import type { Reply } from "./source";

export interface FieldProps {
  form: Form;
  draft: Draft;
  mismatch?: () => void;
  change: (draft: Draft) => void;
  issue?: ForgeIssue;
  login: string;
  repository: Reply<"issue">["repository"];
}

export function Marks({ value }: { value: string }) {
  return /\p{Default_Ignorable_Code_Point}|(?!\n)\p{Cc}/u.test(value) ? (
    <p className="whitespace-pre-wrap">
      <Revealed controls ignorables text={value} />
    </p>
  ) : null;
}
