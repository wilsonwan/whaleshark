/*
  The language a file is highlighted in, from its name. Most extensions are already a name or
  an alias the highlighter knows, such as "ts", "py" or "yml", and pass through as they are.
  The highlighter draws a language it does not know as plain text.
*/

/** Extensions that are not themselves a language name or alias the highlighter knows. */
const extensions: Readonly<Record<string, string>> = {
  h: "c",
  cc: "cpp",
  cxx: "cpp",
  hh: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  htm: "html",
  svg: "xml",
  xhtml: "html",
  plist: "xml",
  cs: "csharp",
  rb: "ruby",
  pyi: "python",
  ps1: "powershell",
  psm1: "powershell",
  gradle: "groovy",
  tf: "terraform",
  tfvars: "terraform",
  mk: "make",
  lock: "",
  txt: "",
};

/** Files known by their whole name. Names are matched in lower case. */
const names: Readonly<Record<string, string>> = {
  makefile: "make",
  gnumakefile: "make",
  dockerfile: "docker",
  containerfile: "docker",
  "cmakelists.txt": "cmake",
  gemfile: "ruby",
  rakefile: "ruby",
  jenkinsfile: "groovy",
  ".bashrc": "shellscript",
  ".bash_profile": "shellscript",
  ".zshrc": "shellscript",
  ".profile": "shellscript",
  ".env": "dotenv",
  ".gitconfig": "ini",
  ".editorconfig": "ini",
};

/** The highlighter's language for a path, or null when its name gives none. */
export function languageForPath(path: string): string | null {
  const name = (path.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (Object.hasOwn(names, name)) return names[name]!;
  const dot = name.lastIndexOf(".");
  // A name with no extension, such as Makefile, is tried as a language of its own.
  if (dot <= 0) return name.replace(/^\./, "") || null;
  const extension = name.slice(dot + 1);
  if (!extension) return null;
  if (Object.hasOwn(extensions, extension)) return extensions[extension] || null;
  return extension;
}
