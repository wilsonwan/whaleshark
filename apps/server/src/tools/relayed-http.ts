import { isDeepStrictEqual } from "node:util";
import type { McpList } from "../mcp/list.ts";
import { shortCredential } from "../mcp/secrets.ts";
import type { HttpOptions } from "./http-transport.ts";

/** How a link reaches a server of the list, with the key and the sign-in that are saved for it. */
export function relayedHttp({
  list,
  id,
  short,
  ...options
}: Omit<HttpOptions, "oauth" | "current"> & {
  list: McpList;
  id: string;
  /** Called when a key was replaced by one that is too short to be told apart in an answer. */
  short: () => void;
}): HttpOptions {
  const { transport, credentials } = options;
  const { oauth } = list;
  return {
    ...options,
    ...(transport.auth === "oauth" && {
      oauth: {
        before: () => oauth.before(id, transport),
        current: () => oauth.current(id, transport),
        response: (generation, status) => oauth.response(id, transport, generation, status),
      },
    }),
    current: () => {
      const values = list.values(id);
      if (values && Object.values(values).some(shortCredential)) short();
      return isDeepStrictEqual(values, credentials);
    },
  };
}
