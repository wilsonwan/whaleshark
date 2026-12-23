import { expect, test } from "vite-plus/test";
import { allowScript, readFacts, readScript } from "./firewall";
import { askScript } from "./powershell";

const program = "C:\\Users\\O'Neil $(calc)\\Whaleshark.exe";
const encoded = Buffer.from(program).toString("base64");
const answer = (facts: object) => Buffer.from(JSON.stringify(facts)).toString("base64") + "\r\n";

test("the path of the program reaches the scripts as data", () => {
  for (const script of [readScript(program, 28222), allowScript(program, 28222, true)]) {
    expect(script).not.toContain("O'Neil");
    expect(script).toContain(encoded);
    expect(askScript(script).length * 3).toBeLessThan(32_000);
  }
});

test("the rules name this program and this port, and public networks only when asked for", () => {
  const script = allowScript(program, 28222, false);
  expect(script).toContain("$rule.ApplicationName = $program");
  expect(script).toContain("$rule.LocalPorts = '28222'");
  expect(script.match(/^Allow .*$/gm)).toEqual([
    "Allow 'Whaleshark phones on private networks' 2 'LocalSubnet,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16'",
    "Allow 'Whaleshark phones over Tailscale' 7 '100.64.0.0/10'",
  ]);
  expect(
    allowScript(program, 28222, true)
      .match(/^Allow .*$/gm)
      ?.at(-1),
  ).toBe("Allow 'Whaleshark phones on public networks' 5 'LocalSubnet'");
});

test("reads what Windows says in any language, and nothing else", () => {
  const facts = {
    rules: ["Whaleshark phones on private networks", "Whaleshark phones over Tailscale"],
    blocked: false,
    heeds: 0,
    networks: [
      { name: "WLAN", category: 1 },
      { name: "Połączenie", category: 0 },
      { name: "以太网", category: 2 },
      { name: "x", category: 9 },
    ],
    others: ["Mur de feu", ""],
  };
  expect(readFacts(answer(facts))).toEqual({
    networks: { WLAN: "private", Połączenie: "public", 以太网: "organisation", x: "public" },
    rules: { private: true, tailnet: true, public: false },
    blocked: false,
    heeds: "yes",
    others: ["Mur de feu"],
  });
  expect(readFacts(answer({ ...facts, heeds: 1 }))?.heeds).toBe("organisation");
  expect(readFacts(answer({ ...facts, heeds: 2 }))?.heeds).toBe("nothing-comes-in");
  for (const bad of ["", "nonsense", answer({}), answer({ ...facts, rules: null })])
    expect(readFacts(bad)).toBeUndefined();
});
