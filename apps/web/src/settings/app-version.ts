export function appVersionLabel(version: string) {
  return version.includes("+") ? version + " (development build)" : version;
}
