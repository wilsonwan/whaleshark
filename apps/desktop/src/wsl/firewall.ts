import { askScript, permissionRefused, runPowerShell, type PowerShellOptions } from "./powershell";

export type NetworkKind = "private" | "public" | "organisation";
/** A kind that is let in only when the person agrees. */
export type OpenNetwork = Exclude<NetworkKind, "private">;

export type RuleKind = NetworkKind | "tailnet";

/** What the person agreed to, besides private networks and Tailscale. */
export interface Agreed {
  networks: readonly OpenNetwork[];
  /** Rules that block this program are turned off. */
  unblock: boolean;
}

export interface FirewallFacts {
  /** The kind that Windows gives the network of each adapter, by the adapter's name. */
  networks: Readonly<Record<string, NetworkKind>>;
  /** Which of the app's own rules are there. */
  rules: Readonly<Record<RuleKind, boolean>>;
  /** Which rules this program has in another folder. An update moves the program. */
  earlier: readonly RuleKind[];
  /** Another rule blocks this program. */
  blocked: boolean;
  /** Whether Windows heeds the rules of this computer. */
  heeds: "yes" | "organisation" | "nothing-comes-in";
  /** Firewalls of other makers. */
  others: readonly string[];
}

export type Allowed = "done" | "refused" | "failed";

const group = "Whaleshark phones";
const names = {
  private: "Whaleshark phones on private networks",
  tailnet: "Whaleshark phones over Tailscale",
  public: "Whaleshark phones on public networks",
  organisation: "Whaleshark phones on networks of organisations",
} as const;
/** NET_FW_PROFILE_TYPE2: 1 is a domain, 2 private and 4 public. */
const rules = {
  private: { profiles: 2, from: "LocalSubnet,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" },
  tailnet: { profiles: 7, from: "100.64.0.0/10" },
  public: { profiles: 4, from: "LocalSubnet" },
  organisation: { profiles: 1, from: "LocalSubnet" },
} as const;
const askMs = 600_000;
const readMs = 60_000;

const start = (program: string) => `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$program = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(program, "utf8").toString("base64")}'))
$policy = New-Object -ComObject HNetCfg.FwPolicy2
`;

/** Reads without a permission. Only numbers and names come from Windows, so no language matters. */
export const readScript = (program: string, port: number) => `${start(program)}$found = @()
$blocked = $false
$earlier = @()
$leaf = [IO.Path]::GetFileName($program)
foreach ($rule in $policy.Rules) {
  if ($rule.Direction -ne 1 -or -not $rule.Enabled) { continue }
  if ($rule.ApplicationName -ne $program) {
    if ($rule.Grouping -eq '${group}' -and [IO.Path]::GetFileName("$($rule.ApplicationName)") -eq $leaf) { $earlier += "$($rule.Name)" }
    continue
  }
  if ($rule.Action -eq 0) { $blocked = $true }
  elseif ($rule.Grouping -eq '${group}' -and $rule.Protocol -eq 6 -and $rule.LocalPorts -eq '${port}') { $found += "$($rule.Name)" }
}
$networks = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetConnectionProfile | ForEach-Object { @{ name = "$($_.InterfaceAlias)"; category = [int]$_.NetworkCategory } })
$others = @()
try { $others = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName FirewallProduct | ForEach-Object { "$($_.displayName)" }) } catch { }
$facts = @{ rules = $found; earlier = $earlier; blocked = $blocked; heeds = [int]$policy.LocalPolicyModifyState; networks = $networks; others = $others }
[Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -Depth 4 $facts))))
`;

/**
 * Runs as the administrator of Windows. It puts the app's own rules in place of earlier ones. The
 * rules that `unblock` turns off are such as Windows makes when somebody closes its own question
 * about a program.
 */
export function allowScript(program: string, port: number, { networks, unblock }: Agreed): string {
  const add = (["private", "tailnet", ...networks] as const).map(
    (kind) => `Allow '${names[kind]}' ${rules[kind].profiles} '${rules[kind].from}'`,
  );
  return `${start(program)}function Allow($name, $profiles, $from) {
  $rule = New-Object -ComObject HNetCfg.FWRule
  $rule.Name = $name
  $rule.Description = 'Lets the phones in that you added in Whaleshark.'
  $rule.Grouping = '${group}'
  $rule.ApplicationName = $program
  $rule.Protocol = 6
  $rule.LocalPorts = '${port}'
  $rule.RemoteAddresses = $from
  $rule.Direction = 1
  $rule.Profiles = $profiles
  $rule.Action = 1
  $rule.Enabled = $true
  $policy.Rules.Add($rule)
}
foreach ($rule in @($policy.Rules)) {
  if ($rule.Grouping -eq '${group}') { $policy.Rules.Remove($rule.Name) }
${unblock ? "  elseif ($rule.Direction -eq 1 -and $rule.Enabled -and $rule.Action -eq 0 -and $rule.ApplicationName -eq $program) { $rule.Enabled = $false }\n" : ""}}
${add.join("\n")}
exit 0
`;
}

const ruleKinds = ["private", "tailnet", "public", "organisation"] as const;
const kinds: readonly NetworkKind[] = ["public", "private", "organisation"];
const heeds = ["yes", "organisation", "nothing-comes-in"] as const;

export function readFacts(output: string): FirewallFacts | undefined {
  try {
    const facts = JSON.parse(Buffer.from(output.trim(), "base64").toString("utf8")) as {
      rules: string[];
      earlier: string[];
      blocked: boolean;
      heeds: number;
      networks: { name: string; category: number }[];
      others: string[];
    };
    const has = (kind: keyof typeof names) => facts.rules.includes(names[kind]);
    return {
      networks: Object.fromEntries(
        facts.networks.map(({ name, category }) => [name, kinds[category] ?? "public"]),
      ),
      rules: {
        private: has("private"),
        tailnet: has("tailnet"),
        public: has("public"),
        organisation: has("organisation"),
      },
      earlier: ruleKinds.filter((kind) => facts.earlier.includes(names[kind])),
      blocked: facts.blocked,
      heeds: heeds[facts.heeds] ?? "organisation",
      others: facts.others.filter((name) => name.trim()),
    };
  } catch {
    return;
  }
}

/** What Windows' firewall lets through to this program, and only to it. */
export class Firewall {
  #program: string;
  #port: number;
  #options: PowerShellOptions;

  constructor(program: string, port: number, options: PowerShellOptions) {
    this.#program = program;
    this.#port = port;
    this.#options = options;
  }

  /** Undefined when Windows did not say. */
  async read(): Promise<FirewallFacts | undefined> {
    const run = await runPowerShell(readScript(this.#program, this.#port), readMs, this.#options);
    return run?.exitCode === 0 ? readFacts(run.output) : undefined;
  }

  /** Windows asks the person for permission. Networks that `agreed` leaves out are kept out after it. */
  async allow(agreed: Agreed): Promise<Allowed> {
    const script = askScript(allowScript(this.#program, this.#port, agreed));
    const code = (await runPowerShell(script, askMs, this.#options))?.exitCode;
    return code === 0 ? "done" : code === permissionRefused ? "refused" : "failed";
  }
}
