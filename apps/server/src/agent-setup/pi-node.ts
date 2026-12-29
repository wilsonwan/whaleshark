/** What Pi 1.11.0's installer asks for. */
export const oldestNodeForPi = [22, 19] as const;

/** From https://nodejs.org/dist/v24.24.0/SHASUMS256.txt. */
export const nodeDownload = {
  version: "24.24.0",
  sha256: {
    x64: "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
    arm64: "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
  },
};

interface NodeDownload {
  version: string;
  sha256: { x64: string; arm64: string };
}

/**
 * A Bash script that leaves a Node.js with npm that Pi can use first on `PATH`. When there is
 * none, it downloads one to `pi-node/current` in the user's data folder, where the `pi` that Pi's
 * installer writes looks for Node.js whenever it starts.
 */
export function nodeScript(
  { version, sha256 }: NodeDownload,
  dist = "https://nodejs.org/dist",
): string {
  const [major, minor] = oldestNodeForPi;
  return `pi_node="\${XDG_DATA_HOME:-$HOME/.local/share}/pi-node"
node_is_enough() {
  command -v npm >/dev/null && node -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    process.exit(major > ${major} || (major === ${major} && minor >= ${minor}) ? 0 : 1);
  ' 2>/dev/null
}
if [ -x "$pi_node/current/bin/node" ]; then
  export PATH="$pi_node/current/bin:$PATH"
fi
if ! node_is_enough; then
  case "$(uname -m)" in
    x86_64 | amd64) node_platform=linux-x64 node_sha256=${sha256.x64} ;;
    aarch64 | arm64) node_platform=linux-arm64 node_sha256=${sha256.arm64} ;;
    *)
      echo "There is no Node.js for this processor: $(uname -m)" >&2
      exit 1
      ;;
  esac
  node_name="node-v${version}-$node_platform"
  echo "Downloading Node.js ${version} from nodejs.org"
  rm -rf "$pi_node"/.partial-*
  node_partial="$pi_node/.partial-$$"
  trap 'rm -rf "$node_partial"' EXIT
  mkdir -p "$node_partial"
  curl -fsSL --connect-timeout 20 "${dist}/v${version}/$node_name.tar.gz" -o "$node_partial/node.tar.gz"
  if ! echo "$node_sha256  $node_partial/node.tar.gz" | sha256sum -c --status -; then
    echo "The checksum of the downloaded Node.js is wrong" >&2
    exit 1
  fi
  tar -xzf "$node_partial/node.tar.gz" -C "$node_partial"
  rm -rf "\${pi_node:?}/$node_name"
  mv "$node_partial/$node_name" "$pi_node/$node_name"
  ln -s "$node_name" "$node_partial/current"
  mv -fT "$node_partial/current" "$pi_node/current"
  rm -rf "$node_partial"
  trap - EXIT
  export PATH="$pi_node/current/bin:$PATH"
  if ! node_is_enough; then
    echo "The downloaded Node.js does not run on this computer" >&2
    exit 1
  fi
  echo "Node.js ${version} is in $pi_node"
fi
`;
}

export const nodeForPi = nodeScript(nodeDownload);

export const nodeForPiWords = `First gets Node.js ${nodeDownload.version} from nodejs.org, only for Pi, if this computer has no Node.js ${oldestNodeForPi.join(".")} or newer with npm.`;
