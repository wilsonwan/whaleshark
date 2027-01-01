import { createContext, useContext, useMemo, useState } from "react";
import { NamedFile } from "../files";
import {
  type Block,
  type FileLinkProps,
  Markdown,
  parseMarkdown,
  type PictureProps,
} from "../markdown";
import { SessionFolder, ThreadLinks } from "../sessions";
import { FilePicture } from "./FilePicture";
import { PictureButton } from "./PictureButton";
import { type NamedPicture, PictureViewer } from "./PictureViewer";
import { PicturesSession } from "./session";

interface Reply {
  answer: boolean;
  session: string;
  item: string;
  streaming: boolean;
  open: (address: string) => void;
}

const ReplyContext = createContext<Reply | null>(null);

const classes = {
  place: "flex my-1 first:mt-0 last:mb-0",
  waiting: "h-45 w-80 max-w-full",
  button: "",
  image: "max-h-80 max-w-full min-h-7 min-w-7 object-contain",
};

function ReplyPicture({ address, label, name, children }: PictureProps) {
  const { session, item, streaming, open } = useContext(ReplyContext)!;
  return (
    <PictureButton
      picture={{ session, kind: "reply", item, id: address }}
      label={label}
      name={name}
      ready={!streaming}
      otherwise={children}
      classes={classes}
      open={() => open(address)}
    />
  );
}

function ReplyFile(props: FileLinkProps) {
  return <NamedFile reply={useContext(ReplyContext)!} Picture={FilePicture} {...props} />;
}

function picturesIn(blocks: readonly Block[]): { address: string; name: string }[] {
  return blocks.flatMap((block) => {
    switch (block.type) {
      case "paragraph":
        return block.children.filter((node) => node.type === "picture");
      case "list":
        return block.items.flatMap((item) => picturesIn(item.children));
      case "blockquote":
        return picturesIn(block.children);
      default:
        return [];
    }
  });
}

/** The text of the agent's message or notice `item`, with the picture files it names. */
export function ReplyText({
  item,
  text,
  answer = false,
  streaming = false,
  reveal = false,
}: {
  item: string;
  text: string;
  answer?: boolean;
  streaming?: boolean;
  reveal?: boolean;
}) {
  const session = useContext(PicturesSession);
  const sessionFolder = useContext(SessionFolder);
  const threads = useContext(ThreadLinks);
  const [opened, setOpened] = useState<{ pictures: NamedPicture[]; start: number } | null>(null);
  const reply = useMemo(() => {
    if (session === null) return null;
    const open = (address: string) => {
      const names = new Map(
        picturesIn(parseMarkdown(text)).map((picture) => [picture.address, picture.name]),
      );
      const pictures = Array.from(names, ([id, name]) => ({
        session,
        kind: "reply" as const,
        item,
        id,
        name,
      }));
      setOpened({ pictures, start: pictures.findIndex(({ id }) => id === address) });
    };
    return { session, item, streaming, open, answer };
  }, [session, item, streaming, text, answer]);
  return (
    <ReplyContext.Provider value={reply}>
      <Markdown
        formulas
        text={text}
        streaming={streaming}
        reveal={reveal}
        Picture={reply ? ReplyPicture : undefined}
        FileLink={reply && !streaming ? ReplyFile : undefined}
        sessionFolder={sessionFolder}
        ThreadLink={threads?.Link}
        ThreadEntry={threads?.Entry}
      />
      {opened && <PictureViewer {...opened} close={() => setOpened(null)} />}
    </ReplyContext.Provider>
  );
}
