import { TokenStore } from "../apps/server/src/tools/tokens.ts";

function observe(issue: TokenStore["issue"]): TokenStore["issue"] {
  return function (this: TokenStore, session, now) {
    const issued = issue.call(this, session, now);
    process.send?.(issued.grant.hash.toString("hex"));
    return issued;
  };
}
TokenStore.prototype.issue = observe(
  Object.getOwnPropertyDescriptors(TokenStore.prototype).issue.value!,
);
