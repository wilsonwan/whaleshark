import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Handlers } from "../methods.ts";
import type { Proofs } from "./proofs.ts";

export function createProofHandlers(
  proofs: Pick<Proofs, "readVideo">,
): Pick<Handlers, "proofs.video"> {
  return {
    "proofs.video": async ({ session, item, offset, length, transfer }, { transfers }) => {
      const bytes = await proofs.readVideo(session, item, offset, length);
      if (!transfers.open(transfer, () => {}))
        throw new MethodError(
          errorCode.invalidParams,
          `This connection already has an open transfer numbered ${transfer}.`,
        );
      transfers.write(transfer, bytes);
      transfers.close(transfer);
      return {};
    },
  };
}
