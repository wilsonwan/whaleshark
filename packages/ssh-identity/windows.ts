export const windowsIdentityMessage =
  "Use a drive path such as C:\\Users\\me\\.ssh\\id_ed25519 or a path starting with ~\\ or ~/, at most 1,024 bytes. Avoid Windows device names.";

// Windows interprets these names as devices even with an extension or a superscript port number.
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:[.:]|$)/i;

export function windowsIdentityPath(path: string): boolean {
  return /^(?:[a-z]:|~)[\\/]/i.test(path) && !path.split(/[\\/]/).some((part) => device.test(part));
}
