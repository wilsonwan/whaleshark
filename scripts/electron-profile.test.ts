import { expect, test } from "vite-plus/test";
import { electronProfile } from "./electron-profile.ts";

test("the AppArmor profile grants user namespaces to the named binary alone", () => {
  expect(electronProfile("/tmp/a b/whaleshark")).toBe(`abi <abi/4.0>,
include <tunables/global>
profile whaleshark-electron "/tmp/a b/whaleshark" flags=(unconfined) {
  userns,
}
`);
  for (const path of ["relative", "/tmp/*", '/tmp/"x', "/tmp/\n"])
    expect(() => electronProfile(path)).toThrow();
});
