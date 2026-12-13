export function bestEffort(cleanup: () => void): void {
  try {
    cleanup();
  } catch {
    return;
  }
}
