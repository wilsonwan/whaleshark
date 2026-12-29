import { Columns3, Hand, MessageCircle, Moon, Waypoints } from "lucide-react";
import type { ReactNode } from "react";
import { cx, inlineIcon } from "../ui/classes";

const points = [
  {
    icon: <MessageCircle />,
    text: "One conversation for the whole project, however long it takes.",
  },
  {
    icon: <Columns3 />,
    text: "The coordinator gives separate work to separate sessions, which run side by side.",
  },
  { icon: <Moon />, text: "It goes on while the app is closed, as long as that computer is on." },
  { icon: <Hand />, text: "It asks when it needs you, on the computer or on the phone." },
];

/** What a project is, for a person who has none. `children` is the button for the first one. */
export function NoProjects({ children }: { children: ReactNode }) {
  return (
    <div className="@container">
      <div className="flex items-start gap-12 @min-[50rem]:pt-6">
        <div className="flex min-w-0 flex-1 flex-col items-start gap-4">
          <h2 className="text-heading">Hand over a bigger goal</h2>
          <p className="max-w-140 text-muted">
            Say what you want in the end. A coordinator splits the work, follows it and tells you
            how it goes. You talk with it as with anyone else.
          </p>
          <ul className="flex flex-col gap-3">
            {points.map(({ icon, text }) => (
              <li key={text} className={cx("flex items-start gap-3", inlineIcon)}>
                <span aria-hidden className="mt-0.5 flex text-accent">
                  {icon}
                </span>
                <span className="max-w-120 min-w-0">{text}</span>
              </li>
            ))}
          </ul>
          {children}
        </div>
        <Example />
      </div>
    </div>
  );
}

function Example() {
  return (
    <div
      aria-hidden
      data-example
      className="pointer-events-none hidden w-95 shrink-0 flex-col gap-3 rounded-card bg-fill p-4 text-small select-none @min-[50rem]:flex"
    >
      <Mine>The shop needs a page for the winter market.</Mine>
      <Answer>
        I split it in three: the page, the photos and the opening hours. All three have begun.
      </Answer>
      <div className="flex items-center gap-2 rounded-row bg-sheet px-3 py-2 text-muted">
        <Waypoints className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-primary">Photos of the stalls</span>
        <span className="size-2 shrink-0 rounded-full bg-working opacity-60" />
        working
      </div>
      <Mine>Use the photos with snow.</Mine>
      <Answer>Done. The page is ready to look at, and it has the new hours too.</Answer>
    </div>
  );
}

const Mine = ({ children }: { children: string }) => (
  <p className="max-w-[85%] self-end rounded-card rounded-br-mark bg-user-msg px-3 py-2">
    {children}
  </p>
);
const Answer = ({ children }: { children: string }) => <p className="max-w-[92%]">{children}</p>;
