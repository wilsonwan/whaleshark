/** Where a push to the remote goes. Undefined when that, or the branch there, is not certain. */
export type PushTarget = (remote: string) => string | undefined;

interface Word {
  text: string;
  quoted: boolean;
}

const maxCommandLength = 400;
const maxNameLength = 60;

const bare = /[A-Za-z0-9_./:@+,-][A-Za-z0-9_./:@+,=-]*/y;
const quoted = /'([A-Za-z0-9 _./:@+,=()#?-]*)'|"([A-Za-z0-9 _./:@+,=()#'?-]*)"/y;
/** Codex names the shell that runs a command, with the command as one quoted word. */
const inShell = /^(?:\/(?:usr\/)?bin\/)?(?:bash|zsh|sh) -l?c '([^']*)'$/;

/** The words of one plain command. Undefined for anything a shell could read in another way. */
export function wordsOf(command: string): Word[] | undefined {
  const words: Word[] = [];
  for (let at = 0; ; at++) {
    bare.lastIndex = quoted.lastIndex = at;
    const plain = bare.exec(command);
    const inQuotes = plain ? null : quoted.exec(command);
    const found = plain ?? inQuotes;
    if (!found) return undefined;
    words.push({ text: inQuotes?.[1] ?? inQuotes?.[2] ?? found[0], quoted: !plain });
    at += found[0].length;
    if (at === command.length) return words;
    if (command[at] !== " ") return undefined;
  }
}

interface Read {
  /** The words that are not options, in their order. */
  names: string[];
  options: Set<string>;
}

interface Allowed {
  /** Options that stand alone. */
  alone?: string;
  /** Options followed by a text for people, which changes nothing about what is done. */
  told?: string;
  /** Options followed by a name. */
  named?: string;
}

const listed = (names = "") => names.split(" ").filter(Boolean);

/** Undefined when a word is not known, so that nothing is left out of the sentence. */
function read(words: readonly Word[], { alone, told, named }: Allowed = {}): Read | undefined {
  const names: string[] = [];
  const options = new Set<string>();
  for (let at = 0; at < words.length; at++) {
    const { text, quoted } = words[at]!;
    const next = words[at + 1];
    if (quoted) return undefined;
    if (!text.startsWith("-")) names.push(text);
    else if (options.has(text)) return undefined;
    else if (listed(alone).includes(text)) options.add(text);
    else if (listed(told).includes(text) && next && !next.text.startsWith("-")) {
      options.add(text);
      at++;
    } else if (listed(named).includes(text) && next && isRef(next.text)) {
      options.add(text);
      at++;
    } else return undefined;
  }
  return { names, options };
}

const isRef = (name: string) =>
  name.length <= maxNameLength &&
  /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(name) &&
  !/\.\.|\/\/|[./]$|\.lock$|^(?:refs|heads|tags|remotes)\/|^(?:[a-z]+_)?head$/i.test(name);

/** A branch, as far as its name can tell. A version is more often a tag. */
const isBranch = (name: string) => isRef(name) && !/^v?\d+(?:\.\d+)*/.test(name);

const isPath = (path: string) =>
  path.length <= maxNameLength &&
  /^\/?[A-Za-z0-9_.][A-Za-z0-9_./-]*$/.test(path) &&
  !path.split("/").some((part) => part === ".." || part === ".") &&
  !path.includes("//") &&
  path.replace(/\/$/, "") !== "";

/** Capital letters are left out, as npm allows none and some look like small ones. */
const npmPackage = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[0-9a-z][0-9a-z.-]*)?$/;
const cratePackage = /^[a-z0-9][a-z0-9_-]*(?:@[0-9][0-9.]*)?$/;
const pythonPackage = /^[a-z0-9][a-z0-9._-]*(?:==[0-9][0-9.]*)?$/;
/** Package managers read such a name as a file in the folder. */
const archive = /\.(?:tgz|tar|gz|bz2|xz|zip|whl)$/;
const scriptName = /^[a-z0-9][a-z0-9:_-]*$/;

const joined = (names: readonly string[]) =>
  names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

function packages(names: readonly string[], pattern: RegExp, verb: string, where = "") {
  if (names.length === 0 || names.length > 3) return undefined;
  const known = (name: string) =>
    name.length <= maxNameLength && pattern.test(name) && !archive.test(name);
  if (!names.every(known)) return undefined;
  return `${verb} the package${names.length === 1 ? "" : "s"} ${joined(names)}${where}?`;
}

type Rule = (words: readonly Word[], target: PushTarget) => string | undefined;

const without =
  (allowed: Allowed, sentence: (names: string[], options: Set<string>) => string | undefined) =>
  (words: readonly Word[]) => {
    const known = read(words, allowed);
    return known && sentence(known.names, known.options);
  };

const exactly = (sentence: string) =>
  without({}, (names) => (names.length === 0 ? sentence : undefined));

function push(words: readonly Word[], target: PushTarget) {
  const known = read(words, {
    alone: "-u --set-upstream -f --force --force-with-lease -d --delete",
  });
  if (!known) return undefined;
  const [remote = "", branch = "", ...more] = known.names;
  if (more.length || !/^[A-Za-z0-9_-]+$/.test(remote) || remote.length > maxNameLength)
    return undefined;
  if (!isRef(branch)) return undefined;
  const { options } = known;
  const has = (...names: string[]) => names.filter((name) => options.has(name)).length;
  const forces = has("-f", "--force", "--force-with-lease");
  const deletes = has("-d", "--delete");
  if (forces && deletes) return undefined;
  const place = target(remote);
  if (!place) return undefined;
  const what = isBranch(branch) ? `the branch ${branch}` : branch;
  if (deletes) return `Delete ${what} on ${place}?`;
  return forces ? `Overwrite ${what} on ${place}?` : `Push ${what} to ${place}?`;
}

const ofBranch = (names: string[], sentence: (name: string) => string) =>
  names.length === 1 && isBranch(names[0]!) ? sentence(names[0]!) : undefined;

const switchRule = (makes: string, alone: boolean) =>
  without({ alone: makes }, (names, options) => {
    const [name = "", ...more] = names;
    if (more.length || !isBranch(name)) return undefined;
    if (options.size) return `Make the branch ${name} and switch to it?`;
    return alone ? `Switch to the branch ${name}?` : undefined;
  });

const git: Record<string, Rule> = {
  push,
  commit: without(
    { alone: "-a --all --amend --no-edit", told: "-m --message -am" },
    (names, options) => {
      if (names.length) return undefined;
      if (options.has("--amend")) return options.size === 1 ? undefined : "Change the last commit?";
      const written = ["-m", "--message", "-am"].some((name) => options.has(name));
      if (!written) return undefined;
      return ["-a", "--all", "-am"].some((name) => options.has(name))
        ? "Commit every changed file?"
        : "Make a commit?";
    },
  ),
  switch: switchRule("-c --create", true),
  checkout: switchRule("-b", false),
  branch: without({ alone: "-d -D --delete" }, (names, options) =>
    ofBranch(names, (name) =>
      options.size ? `Delete the branch ${name} on this computer?` : `Make the branch ${name}?`,
    ),
  ),
  merge: without({ alone: "--no-ff --ff-only" }, (names) =>
    ofBranch(names, (name) => `Merge ${name} into this branch?`),
  ),
  reset: without({ alone: "--hard" }, (names, options) =>
    options.size && (names.length === 0 || (names.length === 1 && names[0] === "HEAD"))
      ? "Throw away all changes that are not in a commit?"
      : undefined,
  ),
};

const pullNumber = (names: string[]) =>
  names.length === 1 && /^[1-9][0-9]{0,8}$/.test(names[0]!) ? names[0] : undefined;

const pulls: Record<string, Rule> = {
  create: without(
    { alone: "--draft -d --fill -f", told: "--title -t --body -b", named: "--base -B --head -H" },
    (names, options) => {
      if (names.length) return undefined;
      const draft = options.has("--draft") || options.has("-d");
      return draft ? "Open a draft PR on GitHub?" : "Open a PR on GitHub?";
    },
  ),
  merge: without({ alone: "--squash -s --merge -m --rebase -r --delete-branch -d" }, (names, o) => {
    const number = pullNumber(names);
    const deletes = o.has("--delete-branch") || o.has("-d");
    return number && `Merge PR ${number}${deletes ? " and delete its branch" : ""}?`;
  }),
  close: without({}, (names) => {
    const number = pullNumber(names);
    return number && `Close PR ${number}?`;
  }),
};

const install = without(
  { alone: "-D --save-dev --dev -E --save-exact --exact -g --global" },
  (names, options) => {
    const everywhere = options.has("-g") || options.has("--global");
    return packages(names, npmPackage, "Install", everywhere ? " for the whole computer" : "");
  },
);
const installAll = without({ alone: "--frozen-lockfile" }, (names) =>
  names.length ? undefined : "Install the packages for this folder?",
);
const installSome = (words: readonly Word[]) => installAll(words) ?? install(words);
const remove = without({}, (names) => packages(names, npmPackage, "Remove"));
const runScript = without({}, (names) =>
  names.length === 1 && names[0]!.length <= maxNameLength && scriptName.test(names[0]!)
    ? `Run the folder's script “${names[0]}”?`
    : undefined,
);
const test = exactly("Run the folder's script “test”?");
const npm: Record<string, Rule> = {
  install: installSome,
  i: installSome,
  ci: installAll,
  uninstall: remove,
  run: runScript,
  test,
};
const pnpm: Record<string, Rule> = {
  add: install,
  install: installAll,
  i: installAll,
  remove,
  run: runScript,
  test,
};

const others: Record<string, Rule> = { add: install, install: installAll, remove };

const cargoOptions = { alone: "--release --all --workspace" };
const cargo: Record<string, Rule> = {
  add: without({}, (names) => packages(names, cratePackage, "Install")),
  test: without(cargoOptions, (names) =>
    names.length ? undefined : "Build the code in this folder and run its tests?",
  ),
  build: without(cargoOptions, (names) =>
    names.length ? undefined : "Build the code in this folder?",
  ),
};
const go: Record<string, Rule> = {
  test: without({}, (names) =>
    names.join() === "./..." ? "Build the code in this folder and run its tests?" : undefined,
  ),
  build: without({}, (names) =>
    names.join() === "./..." ? "Build the code in this folder?" : undefined,
  ),
};
const pip: Record<string, Rule> = {
  install: without({}, (names) => packages(names, pythonPackage, "Install")),
};

const among =
  (rules: Record<string, Rule>): Rule =>
  ([first, ...rest], target) =>
    first && !first.quoted && Object.hasOwn(rules, first.text)
      ? rules[first.text]!(rest, target)
      : undefined;

const programs: Record<string, Rule> = {
  git: among(git),
  gh: among({ pr: among(pulls) }),
  npm: among(npm),
  pnpm: among(pnpm),
  yarn: among(others),
  bun: among(others),
  cargo: among(cargo),
  go: among(go),
  pip: among(pip),
  pip3: among(pip),
  rm: without({ alone: "-r -f -rf -fr -R" }, (names, options) => {
    if (names.length !== 1 || !isPath(names[0]!)) return undefined;
    const inside = [...options].some((option) => /r/i.test(option));
    return inside ? `Delete ${names[0]} with everything in it?` : `Delete the file ${names[0]}?`;
  }),
  mkdir: without({ alone: "-p" }, (names) =>
    names.length === 1 && isPath(names[0]!) ? `Make the folder ${names[0]}?` : undefined,
  ),
  cat: without({}, (names) =>
    names.length === 1 && isPath(names[0]!) ? `Read the file ${names[0]}?` : undefined,
  ),
  ls: without({ alone: "-l -a -la -al" }, (names) => {
    if (names.length === 0) return "List the files in the folder?";
    return names.length === 1 && isPath(names[0]!) ? `List the files in ${names[0]}?` : undefined;
  }),
};

/**
 * What a command does, as a question. It is undefined unless every word of the command is known,
 * because a person who reads the sentence may not read the command.
 */
export function commandSentence(command: string, target: PushTarget): string | undefined {
  if (command.length > maxCommandLength) return undefined;
  const words = wordsOf(inShell.exec(command)?.[1] ?? command);
  return words && among(programs)(words, target);
}
