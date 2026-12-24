import type { CloudProvider, DictationModel, ModelDownload } from "@whaleshark/protocol";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  chooseSpeech,
  cloudReady,
  missingForCloud,
  readSpeechChoice,
  shownProvider,
  useSpeechMachines,
  type CloudSettings,
  useDictationOf,
  useSpeechTarget,
} from "../dictation";
import { chooseVoice, readVoiceChoice } from "../read-aloud";
import type { Outcome } from "../sessions";
import type { FirstTalk } from "./first-talk";
import { spokenLanguages } from "./spoken-languages";

export type Way = "model" | "cloud";

const never = () => () => {};
const none = () => undefined;

const arriving = (download: ModelDownload | undefined) =>
  download?.state === "downloading" || download?.state === "ready";

const received = (download: ModelDownload, bytes: number) =>
  download.state === "ready" ? bytes : download.state === "downloading" ? download.received : 0;

/** The services that need no more than a key and consent. */
const offered = (cloud: CloudSettings) =>
  cloud.providers.flatMap(({ id }) => {
    const missing = missingForCloud(cloud, id);
    return missing === "address" || missing === "model" ? [] : [id];
  });

/** Gets what a first dictation or conversation lacks, and starts it when that is there. */
export function useFirstTalk(talk: FirstTalk, close: () => void) {
  const { source } = talk.target;
  const status = useDictationOf(source);
  const state = status.status === "available" ? status.state : undefined;
  const machines = useSpeechMachines();
  const speech = useSpeechTarget(talk.machine);
  const reader = useSyncExternalStore(
    talk.voice?.subscribe ?? never,
    talk.voice?.status ?? none,
    talk.voice?.status ?? none,
  );
  const voice = reader?.status === "available" ? reader.state.model : undefined;
  const settings = status.status === "available" && status.engines ? status.state.cloud : undefined;
  const services = settings ? offered(settings) : [];
  const cloud = services.length > 0 ? settings : undefined;

  const [began] = useState(() => ({
    choice: readSpeechChoice(machines, talk.machine),
    model: state?.models.find((model) => model.id === state.model),
  }));
  const alreadyArriving =
    (!talk.model || arriving(began.model?.download)) && (!talk.voice || arriving(voice?.download));
  const [recommended, setRecommended] = useState<DictationModel["id"] | null | undefined>(() =>
    !talk.model || began.model?.download.state === "downloading" ? began.model?.id : undefined,
  );
  const [picked, setPicked] = useState<Way>();
  const [pickedProvider, setPickedProvider] = useState<CloudProvider>();
  const [wanted, setWanted] = useState(alreadyArriving);
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<string>();
  const settled = recommended !== undefined;

  useEffect(() => {
    if (settled) return;
    let gone = false;
    void source.recommend(spokenLanguages()).then((reply) => {
      if (!gone) setRecommended(reply.ok ? reply.value : began.model?.id);
    });
    return () => {
      gone = true;
    };
  }, [source, settled, began]);

  const find = (id: string | null | undefined) => state?.models.find((item) => item.id === id);
  const model = settled ? (find(recommended) ?? find(began.model?.id)) : undefined;
  const cloudFirst = began.choice.cloud || recommended === null;
  const way: Way = cloud && talk.model ? (picked ?? (cloudFirst ? "cloud" : "model")) : "model";
  const shown = cloud && shownProvider(began.choice, cloud);
  const provider =
    pickedProvider ?? services.find((id) => id === shown) ?? services[0] ?? ("custom" as const);
  const lacks = cloud ? missingForCloud(cloud, provider) : null;

  const speechThere =
    !talk.model ||
    (way === "cloud"
      ? !!cloud && cloudReady(cloud, provider)
      : model?.download.state === "ready" && state?.model === model.id);
  const voiceThere = !talk.voice || voice?.download.state === "ready";
  const downloads = [
    ...(talk.model && way === "model" && model ? [model] : []),
    ...(talk.voice && voice ? [voice] : []),
  ];
  const failed = downloads
    .map(({ download }) => (download.state === "failed" ? download.message : undefined))
    .find((message) => message !== undefined);
  const running = wanted && !asking && !failed;
  const coming = downloads.every(({ download }) => arriving(download));

  const wasComing = useRef(coming);
  useEffect(() => {
    if (wasComing.current && !coming) setWanted(false);
    wasComing.current = coming;
  }, [coming]);

  const started = useRef(false);
  useEffect(() => {
    if (!running || !speechThere || !voiceThere || started.current) return;
    started.current = true;
    close();
    talk.start(speech());
  }, [running, speechThere, voiceThere, close, talk, speech]);

  async function getSpeech(key: string | undefined): Promise<Outcome<void> | undefined> {
    if (way === "cloud" && cloud) {
      const { customAddress } = cloud;
      if (key) {
        const saved = await source.setKey({ provider, key });
        if (!saved.ok) return saved;
      }
      if (!cloudReady(cloud, provider)) {
        const allowed = await source.consent({
          provider,
          given: true,
          ...(provider === "custom" && customAddress && { address: customAddress }),
        });
        if (!allowed.ok) return allowed;
      }
      chooseSpeech(began.choice, {
        cloud: true,
        provider,
        cloudComputer: began.choice.modelComputer,
      });
      return undefined;
    }
    if (!model) return undefined;
    if (began.choice.cloud) chooseSpeech(began.choice, { cloud: false });
    if (state?.model !== model.id) {
      const set = await source.configure({ model: model.id });
      if (!set.ok) return set;
    }
    return arriving(model.download) ? undefined : source.download(model.id);
  }

  async function getVoice(): Promise<Outcome<void> | undefined> {
    if (!talk.voice) return undefined;
    if (readVoiceChoice().kind !== "model") chooseVoice({ kind: "model" });
    return arriving(voice?.download) ? undefined : talk.voice.download();
  }

  /** Gets everything that is missing. `key` is the one typed for the cloud service. */
  async function get(key?: string) {
    setFailure(undefined);
    setAsking(true);
    setWanted(true);
    const speechReply = talk.model ? await getSpeech(key) : undefined;
    const reply = speechReply?.ok === false ? speechReply : await getVoice();
    setAsking(false);
    if (reply?.ok === false) {
      setWanted(false);
      setFailure(reply.failure.message);
    }
  }

  async function cancel() {
    const replies = await Promise.all([
      talk.model && model?.download.state === "downloading"
        ? source.cancelDownload(model.id)
        : undefined,
      voice?.download.state === "downloading" ? talk.voice?.cancelDownload() : undefined,
    ]);
    const refused = replies.find((reply) => reply?.ok === false);
    if (refused?.ok === false) setFailure(refused.failure.message);
    else setWanted(false);
  }

  const total = downloads.reduce((sum, { bytes }) => sum + bytes, 0);
  const done = downloads.reduce((sum, { download, bytes }) => sum + received(download, bytes), 0);
  return {
    available: !!state,
    model,
    recommended: !!model && model.id === recommended,
    voice,
    cloud,
    services,
    cloudFirst,
    way,
    setWay: setPicked,
    provider,
    setProvider: setPickedProvider,
    lacks,
    failure: failure ?? failed,
    /** Whether an answer of the server is awaited before anything can be pressed. */
    waiting: !settled || asking,
    /** How much is there of what is being downloaded, or null when nothing is. */
    progress: running && downloads.length > 0 ? { done, total } : null,
    get,
    cancel,
  };
}
