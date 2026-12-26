import { mediaResponse, type MediaStreamInfo } from "@whaleshark/protocol";

interface Fetch {
  request: Request;
  clientId: string;
  respondWith(response: Promise<Response>): void;
}
interface WorkerScope {
  clients: {
    claim(): Promise<void>;
    get(
      id: string,
    ): Promise<{ postMessage(message: unknown, ports: MessagePort[]): void } | undefined>;
  };
  addEventListener(
    type: "activate",
    listener: (event: { waitUntil(work: Promise<void>): void }) => void,
  ): void;
  addEventListener(type: "fetch", listener: (event: Fetch) => void): void;
}

const worker = globalThis as unknown as WorkerScope;
worker.addEventListener("activate", (event) => event.waitUntil(worker.clients.claim()));
worker.addEventListener("fetch", (event) => {
  const { request, clientId } = event;
  if (new URL(request.url).pathname.startsWith("/whaleshark-media/"))
    event.respondWith(serve(request, clientId));
});

export default async function serve(request: Request, id: string) {
  const client = await worker.clients.get(id);
  if (!client) return new Response(null, { status: 404 });
  function ask<T>(offset?: number, length?: number) {
    return new Promise<T>((resolve, reject) => {
      const { port1, port2 } = new MessageChannel();
      const fail = () => {
        port1.close();
        reject(new Error("Could not read the file."));
      };
      const timer = setTimeout(fail, 30000);
      port1.onmessage = ({ data }: MessageEvent<T>) => {
        clearTimeout(timer);
        port1.close();
        if (data === undefined) fail();
        else resolve(data);
      };
      client?.postMessage({ url: request.url, offset, length }, [port2]);
    });
  }
  const info = await ask<MediaStreamInfo>();
  return mediaResponse(request.headers.get("Range"), info, (offset, length) =>
    ask<Uint8Array<ArrayBuffer>>(offset, length),
  );
}
