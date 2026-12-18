export interface DownloadReply {
  status: number;
  location: string | undefined;
  contentRange: string | undefined;
  body: AsyncIterable<Uint8Array>;
}

/**
 * Where downloads come from. It never follows a redirect: it returns the redirect reply. When the
 * signal aborts, the request ends and the body's iteration rejects.
 */
export interface DownloadSource {
  get(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<DownloadReply>;
}

export const httpsSource: DownloadSource = {
  async get(url, headers, signal) {
    if (url.protocol !== "https:") throw new Error("Only https addresses are fetched");
    const response = await fetch(url, { headers, signal, redirect: "manual" });
    return {
      status: response.status,
      location: response.headers.get("location") ?? undefined,
      contentRange: response.headers.get("content-range") ?? undefined,
      body: response.body ?? emptyBody(),
    };
  },
};

async function* emptyBody(): AsyncGenerator<Uint8Array> {}
