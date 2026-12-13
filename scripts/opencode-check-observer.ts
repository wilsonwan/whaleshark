import { fields, OpenCodeHttp } from "../apps/server/src/opencode-http.ts";

function observe(get: OpenCodeHttp["get"]): OpenCodeHttp["get"] {
  return async function (this: OpenCodeHttp, path, budget) {
    const reply = await get.call(this, path, budget);
    if (path.endsWith("/context/usage") && fields(reply) && fields(reply.data)) {
      const { sessionID, throughSeq, window } = reply.data;
      if (
        typeof sessionID === "string" &&
        sessionID.length <= 1024 &&
        path === "/experimental/session/" + sessionID + "/context/usage" &&
        typeof throughSeq === "number" &&
        fields(window) &&
        typeof window.measured === "number" &&
        typeof window.limit === "number"
      )
        process.send?.({
          id: sessionID,
          seq: throughSeq,
          measured: window.measured,
          limit: window.limit,
        });
    }
    return reply;
  };
}
OpenCodeHttp.prototype.get = observe(
  Object.getOwnPropertyDescriptors(OpenCodeHttp.prototype).get.value!,
);
