import { Toggle } from "@base-ui/react/toggle";

export function App() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col items-start justify-center gap-5 px-8">
      <h1 className="text-4xl font-semibold tracking-tight">Whaleshark</h1>
      <Toggle className="rounded-md border border-slate-400 px-4 py-2 data-pressed:bg-slate-800 data-pressed:text-white">
        Sample toggle
      </Toggle>
    </main>
  );
}
