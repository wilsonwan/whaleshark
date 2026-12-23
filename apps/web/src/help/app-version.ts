/** The app's version for people. A `+` starts the build id of an app that is not from a release. */
export function appVersionLabel(version: string) {
  const [release, build] = version.split("+");
  return build ? `${release}, own build (${build})` : version;
}
