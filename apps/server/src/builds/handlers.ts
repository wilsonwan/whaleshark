import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Handlers } from "../methods.ts";
import type { Builds } from "./builds.ts";

export function createBuildHandlers(builds: Pick<Builds, "read">): Pick<Handlers, "builds.read"> {
  return {
    "builds.read": async ({ build, offset, length, transfer }, { transfers }) => {
      const bytes = await builds.read(build, offset, length);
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
