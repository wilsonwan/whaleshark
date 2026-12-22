export default {
  valid: ['useSavedSetting("theme")', 'const words = ["localStorage"]', "sessionStorage.clear()"],
  invalid: [
    'localStorage.getItem("a")',
    "const storage = localStorage",
    'globalThis.localStorage?.setItem("a", "b")',
    'window["localStorage"].clear()',
  ],
};
