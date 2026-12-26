export function dialogOpen() {
  return !!document.querySelector(
    ':is([role="dialog"],[role="alertdialog"]):not([data-ending-style])',
  );
}
