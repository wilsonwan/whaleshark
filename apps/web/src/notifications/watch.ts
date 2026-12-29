import { errorCode, type Notification } from "@whaleshark/protocol";
import { gatherChanges } from "./changes";
import { showView } from "../history";
import { onSessionVisible } from "./visible";
import type { MachinesStore } from "../machines/store";
import { projectName, type SessionSource, type Session, openSession } from "../sessions";
import { type Asked, askedBy, endedWith, filesAsked, readRequest } from "./asked";
import { cardOfAsk, type Request, showCard } from "../requests";
import type { DesktopNotifications, Given } from "../desktop";
import { automationLines, changeLines, display, guestLines, lines, type Named } from "./display";
import { answerGiven, type Offer, offerOf } from "./offer";
import { noticeField } from "./receive";
import type { Missions } from "../sessions";
import { ownKept } from "../saved-settings";
import { readSavedSetting, watchSavedSettings } from "../saved-settings/store";
import { notificationChoices, notificationSupport } from "./settings";

const automationKey = "schedule:";
const guestKey = "guest:";
const changeKey = "change:";
export const maxReadMs = 2000;
/** How long the card of a request in the chat of its project may take to be on the screen. */
const cardDrawnMs = 100;

interface Failed {
  machine: string;
  schedule: string;
  /** Whether its computer has told of the automation itself. */
  listed: boolean;
  unfollow?: () => void;
}

interface Followed {
  source: SessionSource;
  name: string;
  sessions: Map<string, Session>;
  stop?: () => void;
}

export function watchNotifications(
  desktop: DesktopNotifications,
  sources: readonly SessionSource[],
  machines:
    | (Pick<MachinesStore, "get" | "subscribe"> & Partial<Pick<MachinesStore, "desktop">>)
    | null,
  /** Whether a session, or a request of it, is on the screen. */
  isVisible: (key: string, request?: string) => boolean,
  missing: () => void,
  /** Shows the guests that a notice about one or about all of them is of. */
  openGuests: (guest: string) => void = () => {},
) {
  const support = notificationSupport(desktop);
  let badgeEnabled = readSavedSetting("notify.badge");
  const followed = new Map<string, Followed>();
  interface Delivery {
    request: string | undefined;
    unfollow?: () => void;
    retry?: ReturnType<typeof setTimeout>;
  }
  const shown = new Map<string, Delivery>();
  const failures = new Map<string, Failed>();
  const offers = new Map<string, { key: string; request: Request; offer: Offer }>();
  let offered = 0;
  let focused: boolean | undefined;
  let supported = false;
  let stopped = false;
  let badge: { count: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function writeBadge(count: number) {
    if (badge?.count === count) return;
    const write = { count };
    badge = write;
    void desktop.setBadge(count).then((badgeSupported) => {
      if (!stopped && badge === write) support.report({ badgeSupported });
    });
  }

  function updateBadge() {
    clearTimeout(timer);
    if (!badgeEnabled) return writeBadge(0);
    let count = 0;
    const now = Date.now();
    let next = Infinity;
    for (const machine of followed.keys())
      for (const { data } of missions(machine)?.snapshot().rows.values() ?? [])
        count += data.needsYou;
    for (const { sessions } of followed.values()) {
      for (const session of sessions.values()) {
        if (session.mission) continue;
        if (session.state !== "needs-you" || !session.unread || session.archivedAt !== null)
          continue;
        if (session.snoozedUntil !== null && session.snoozedUntil > now) {
          next = Math.min(next, session.snoozedUntil);
        } else count++;
      }
    }
    if (next !== Infinity) timer = setTimeout(updateBadge, Math.min(next - now, 2 ** 31 - 1));
    writeBadge(Math.min(count, 9999));
  }

  function resolve(key: string) {
    const slash = key.indexOf("/");
    const entry = followed.get(key.slice(0, slash));
    const id = entry?.source.forMachine ? key : key.slice(slash + 1);
    return { source: entry?.source, session: entry?.sessions.get(id) };
  }

  function schedules(machine: string) {
    const source = followed.get(machine)?.source;
    return (source?.forMachine?.(machine) ?? source)?.schedules;
  }

  function missions(machine: string) {
    const source = followed.get(machine)?.source;
    return (source?.forMachine?.(machine) ?? source)?.missions;
  }

  /** The project that a session works for, when its computer has told of it. */
  const projectOf = ({ mission, machine }: Session) =>
    mission && missions(machine)?.snapshot().rows.get(mission.id);

  function named(session: Session): Named {
    const project = projectOf(session);
    if (!project) return session;
    const part = session.mission?.part;
    const thread = part && (missions(session.machine)?.threadTitle(part) ?? session.title);
    return { title: project.data.title, thread };
  }

  function stillOpen(
    session: Session | undefined,
    request: string | undefined,
  ): session is Session {
    if (!session?.unread || session.archivedAt !== null) return false;
    if (request === undefined || session.request?.id === request) return true;
    const { mission, machine } = session;
    if (!mission) return false;
    const store = missions(machine);
    const row = store?.snapshot().rows.get(mission.id);
    if (!row?.data.needsYou) return false;
    const coordinator = row.data.session;
    if (coordinator === null || resolve(`${machine}/${coordinator}`).session !== session)
      return false;
    const detail = store?.known(mission.id);
    return (
      !detail ||
      detail.mission.updatedAt < row.data.updatedAt ||
      detail.asks.some((ask) => ask.id === request)
    );
  }

  /** Whether the automation is gone, or ran again without failing. */
  function recovered(failure: Failed) {
    const { machine, schedule } = failure;
    if (!followed.has(machine)) return true;
    const row = schedules(machine)?.snapshot().rows.get(schedule);
    if (!row) return failure.listed;
    failure.listed = true;
    const outcome = row.data.lastRun?.outcome;
    return outcome !== "failed" && outcome !== "starting";
  }

  function forgetFailure(key: string, failure: Failed) {
    failure.unfollow?.();
    if (failures.get(key) === failure) failures.delete(key);
  }

  function forgetShown(key: string) {
    shown.get(key)?.unfollow?.();
    clearTimeout(shown.get(key)?.retry);
    shown.delete(key);
  }

  function closeOld() {
    for (const [key, { request }] of shown) {
      if ((focused && isVisible(key, request)) || !stillOpen(resolve(key).session, request)) {
        forgetShown(key);
        desktop.close(key);
      }
    }
    for (const [key, failure] of failures) {
      if (!recovered(failure)) continue;
      forgetFailure(key, failure);
      desktop.close(key);
    }
    for (const [token, { key, request }] of offers)
      if (!stillOpen(resolve(key).session, request.id)) offers.delete(token);
  }

  const closeOldOnceWholeListIsIn = () => queueMicrotask(closeOld);

  function answerable(key: string, request: Request | undefined) {
    for (const [token, offer] of offers) if (offer.key === key) offers.delete(token);
    const offer = desktop.onAnswer && request && offerOf(request);
    if (!offer) return;
    const token = String(++offered);
    offers.set(token, { key, request, offer });
    return { token, offer };
  }

  /** Where the ask for a folder stands that a notice told of. */
  function folderAsk({ machine, mission }: Session, request: string) {
    const detail = mission && missions(machine)?.known(mission.id);
    const isFolder = detail?.asks.some((ask) => ask.id === request && ask.folder !== undefined);
    return isFolder ? { machine, id: mission!.id, card: cardOfAsk(request) } : undefined;
  }

  /** Tells in the place of the request why the answer given there did not reach the agent. */
  function unsent(key: string, why: string) {
    const { source, session } = resolve(key);
    if (stopped || !source || !session) return;
    const project = projectName(source.getState(), session.project);
    void desktop.show({
      key,
      ...lines(named(session), { text: `Not sent: ${why}` }, undefined, project),
      silent: true,
      urgency: "normal",
    });
  }

  async function answer(given: Given) {
    const held = offers.get(given.token);
    if (!held) return;
    offers.delete(given.token);
    const { key, request, offer } = held;
    const reply = answerGiven(offer, given);
    if (typeof reply === "string") return unsent(key, reply);
    const { source, session } = resolve(key);
    if (!source || !stillOpen(session, request.id)) return;
    const outcome = await source.answer(session.id, request.id, reply);
    if (!outcome.ok && outcome.failure.code !== errorCode.requestClosed)
      unsent(key, outcome.failure.message);
  }

  /** The computer's name, or undefined where it says nothing new. */
  function shownName(machine: string) {
    if (readSavedSetting("notify.asked") && followed.size === 1) return;
    return followed.get(machine)?.name;
  }

  function receiveAutomation(
    machine: string,
    schedule: string,
    item: Notification,
    first: boolean,
  ) {
    const choice = display(item, !!focused, false, first, notificationChoices());
    const failure: Failed = { machine, schedule, listed: false };
    if (!choice || recovered(failure)) return;
    const key = machine + "/" + automationKey + schedule;
    const name = schedules(machine)?.known(schedule)?.name;
    const { words, silent, urgency } = choice;
    failures.get(key)?.unfollow?.();
    failures.set(key, failure);
    failure.unfollow = schedules(machine)?.subscribe(closeOldOnceWholeListIsIn);
    const forget = () => forgetFailure(key, failure);
    void desktop
      .show({
        key,
        ...automationLines(name, words, shownName(machine)),
        silent,
        urgency,
      })
      .then(forget, forget);
  }

  const changes = gatherChanges((machine, item, names) => {
    if (!readSavedSetting("notify.on")) return;
    void desktop.show({
      key: machine + "/" + changeKey + item.change,
      ...changeLines(item, names),
      silent: true,
      urgency: "low",
    });
  });

  /** Says who can see a session now. No kind of notification switches it off alone. */
  function receiveGuest(machine: string, item: Notification, first: boolean) {
    if (!readSavedSetting("notify.on") || !followed.has(machine)) return;
    if (item.by === ownKept.app()) return;
    void desktop.show({
      key: machine + "/" + guestKey + item.guest,
      ...guestLines(item, shownName(machine)),
      silent: first,
      urgency: "normal",
    });
  }

  function receive(machine: string, item: Notification, first: boolean) {
    if (item.change !== undefined) {
      const name = followed.get(machine)?.name;
      if (name !== undefined) changes.heard(machine, name, item);
      return;
    }
    if (item.guest !== undefined) return receiveGuest(machine, item, first);
    if (item.schedule !== undefined) return receiveAutomation(machine, item.schedule, item, first);
    const key = machine + "/" + item.session;
    const request = item.cause === "needs-you" ? item.request?.id : undefined;
    const choose = () =>
      display(item, !!focused, isVisible(key, request), first, notificationChoices());
    const choice = choose();
    if (!choice) return;
    const { source, session } = resolve(key);
    if (!source || !stillOpen(session, request)) return;
    forgetShown(key);
    if (shown.size >= 24) {
      const oldest = shown.keys().next().value!;
      forgetShown(oldest);
      desktop.close(oldest);
    }
    const delivery: Delivery = {
      request,
      unfollow:
        request && request !== session.request?.id && session.mission
          ? missions(machine)?.follow(session.mission.id)
          : undefined,
    };
    shown.set(key, delivery);
    const isMessage = (session: Session) =>
      item.cause === "finished" && !session.mission?.part && !!projectOf(session);
    let revision = 0;
    function show(asked?: Asked, read?: Request) {
      if (shown.get(key) !== delivery) return;
      const { source, session } = resolve(key);
      const choice = choose();
      if (!source || !stillOpen(session, request) || !choice) return forgetShown(key);
      const version = ++revision;
      function forget() {
        if (shown.get(key) === delivery && version === revision) forgetShown(key);
      }
      const { silent, urgency } = choice;
      const words = isMessage(session) ? "New message" : choice.words;
      const project = projectName(source.getState(), session.project);
      const files = read && filesAsked(session);
      const answers = answerable(key, files ? undefined : read);
      const said = files ?? answers?.offer.whole ?? asked ?? words;
      void desktop
        .show({
          key,
          ...lines(named(session), said, shownName(machine), project),
          silent: version > 1 || silent,
          urgency: version > 1 ? "low" : urgency,
          ...(answers && {
            answer: {
              token: answers.token,
              buttons: answers.offer.buttons.map(({ text }) => text),
              ...(answers.offer.reply && { reply: "Your answer" }),
            },
          }),
        })
        .then(forget, forget);
    }
    if (!readSavedSetting("notify.asked")) {
      const chat = projectOf(session)?.data.session;
      const mayHaveCard = request !== undefined && !!chat && isVisible(`${machine}/${chat}`);
      if (focused && mayHaveCard) setTimeout(show, cardDrawnMs);
      else show();
    } else if (request === undefined || request !== session.request?.id)
      show(endedWith(session, isMessage(session) ? undefined : choice.words));
    else {
      const current = () =>
        shown.get(key) === delivery && resolve(key).session?.request?.id === request;
      const lookup = async (pause: number) => {
        if (!current() || !readSavedSetting("notify.asked")) return;
        const read = await readRequest(source, session.id, request, maxReadMs);
        if (!current()) return;
        if (!readSavedSetting("notify.asked")) {
          if (!revision) show();
          return;
        }
        if (read) return show(askedBy(read), read);
        if (!revision) show();
        if (shown.get(key) === delivery && desktop.onAnswer)
          delivery.retry = setTimeout(() => void lookup(Math.min(30_000, pause * 2)), pause);
      };
      void lookup(1000);
    }
  }

  const merged = new Map<SessionSource, () => void>();
  const counted = new Map<Missions, () => void>();
  function missionsChanged() {
    updateBadge();
    closeOldOnceWholeListIsIn();
  }
  function followMissions() {
    const stores = new Set([...followed.keys()].flatMap((machine) => missions(machine) ?? []));
    for (const [store, stop] of counted) {
      if (stores.has(store)) continue;
      stop();
      counted.delete(store);
    }
    for (const store of stores)
      if (!counted.has(store)) counted.set(store, store.subscribe(missionsChanged));
  }
  function refresh() {
    const active = new Set<string>();
    for (const source of sources) {
      const status = source.getConnection();
      const state = source.getState();
      if (source.forMachine && state) {
        for (const machine of state.machines) {
          if (!machine.active) continue;
          active.add(machine.id);
          followed.set(machine.id, { source, name: machine.name, sessions: new Map() });
        }
        for (const session of state.sessions)
          followed.get(session.machine)?.sessions.set(session.id, session);
        continue;
      }
      if (status.source !== "server" || status.state.machine === null || !state) continue;
      const id = status.state.machine;
      const summary = machines?.get().machines.find((machine) => machine.id === id);
      if (machines && !summary?.active) continue;
      active.add(id);
      const entry = followed.get(id) ?? { source, name: "", sessions: new Map<string, Session>() };
      entry.sessions = new Map(state.sessions.map((session) => [session.id, session]));
      entry.name = summary?.name ?? status.machine ?? id;
      followed.set(id, entry);
    }
    for (const [id, entry] of followed) {
      if (active.has(id)) continue;
      entry.stop?.();
      followed.delete(id);
    }
    if (supported) {
      for (const [id, entry] of followed) {
        if (entry.source.forMachine) {
          if (!merged.has(entry.source))
            merged.set(
              entry.source,
              entry.source.subscribeNotifications((item, first) => {
                const field = noticeField(item);
                const subject = item[field]!;
                const slash = subject.indexOf("/");
                receive(
                  subject.slice(0, slash),
                  { ...item, [field]: subject.slice(slash + 1) },
                  first,
                );
              }),
            );
          continue;
        }
        entry.stop ??= entry.source.subscribeNotifications((item, first) =>
          receive(id, item, first),
        );
      }
    }
    followMissions();
    closeOld();
    updateBadge();
  }

  const ends = [
    desktop.onFocusChange((value) => {
      focused = value;
      closeOld();
    }),
    desktop.onClick((key) => {
      const slash = key.indexOf("/");
      if (key.startsWith(automationKey, slash + 1)) {
        const id = key.slice(slash + 1 + automationKey.length);
        showView({ kind: "schedules", machine: key.slice(0, slash), id });
        return;
      }
      if (key.startsWith(guestKey, slash + 1))
        return openGuests(key.slice(slash + 1 + guestKey.length));
      if (key.startsWith(changeKey, slash + 1)) return;
      const { source, session } = resolve(key);
      if (!source) return;
      const request = shown.get(key)?.request;
      forgetShown(key);
      if (!session) return missing();
      const folder = request === undefined ? undefined : folderAsk(session, request);
      openSession(source, session, folder && (() => showCard(folder)));
    }),
    ...(desktop.onAnswer ? [desktop.onAnswer((given) => void answer(given))] : []),
    watchSavedSettings(["notify.badge"], () => {
      const enabled = readSavedSetting("notify.badge");
      if (enabled === badgeEnabled) return;
      badgeEnabled = enabled;
      updateBadge();
    }),
    onSessionVisible(closeOld),
    ...sources.flatMap((source) => [
      source.subscribe(refresh),
      source.subscribeConnection(refresh),
    ]),
  ];
  if (machines) ends.push(machines.subscribe(refresh));
  refresh();
  const ownDevice = machines?.desktop?.device?.().catch(() => undefined);
  void Promise.all([desktop.focused(), desktop.supported(), ownDevice]).then(
    ([initial, available, device]) => {
      if (stopped) return;
      if (device) changes.ownKey(device.key);
      focused ??= initial;
      supported = available;
      support.report({ supported });
      refresh();
    },
  );

  return () => {
    stopped = true;
    changes.stop();
    for (const end of ends) end();
    for (const stop of merged.values()) stop();
    for (const stop of counted.values()) stop();
    for (const entry of followed.values()) entry.stop?.();
    followed.clear();
    closeOld();
    updateBadge();
  };
}
