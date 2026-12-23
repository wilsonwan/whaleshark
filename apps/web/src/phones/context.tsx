import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useDesktop } from "../connection";
import { useMachinesStore } from "../machines";
import { mockPhones } from "./mock-source";
import { phoneRows, type PhonesAt } from "./phone-rows";
import { createPhonesSource, type PhonesSource, type PhonesStatus } from "./source";

export interface Computer {
  /** Its connection. */
  id: string;
  name: string;
  connected: boolean;
}

interface Read {
  source: PhonesSource;
  status: PhonesStatus;
}

export interface ComputerPhones extends Computer {
  read?: Read;
}

const nothing = { status: "unavailable", reason: "not-connected" } as const;
const never = () => () => {};
const Phones = createContext<readonly ComputerPhones[]>([]);

/** Follows the phones of every computer, for the parts of a page that show them. */
export function PhonesProvider({
  computers,
  sample = false,
  children,
}: {
  computers: readonly Computer[];
  sample?: boolean;
  children: ReactNode;
}) {
  const { server } = useDesktop();
  const desktop = useMachinesStore()?.desktop;
  const [reads, setReads] = useState<ReadonlyMap<string, Read>>(new Map());
  const report = useCallback(
    (id: string, read?: Read) =>
      setReads((before) => {
        const next = new Map(before);
        if (read) next.set(id, read);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const reachable = computers.filter(({ id }) => sample || desktop?.server(id) || server);
  return (
    <Phones value={reachable.map((computer) => ({ ...computer, read: reads.get(computer.id) }))}>
      {reachable.map(({ id }) => (
        <Follow key={id} machine={id} sample={sample} report={report} />
      ))}
      {children}
    </Phones>
  );
}

function Follow({
  machine,
  sample,
  report,
}: {
  machine: string;
  sample: boolean;
  report: (id: string, read?: Read) => void;
}) {
  const source = usePhonesSource(machine, sample);
  const status = useSyncExternalStore(
    source?.subscribe ?? never,
    source?.status ?? (() => nothing),
  );
  useEffect(() => {
    if (!source) return;
    report(machine, { source, status });
    return () => report(machine);
  }, [machine, source, status, report]);
  return null;
}

function usePhonesSource(machine: string, sample: boolean): PhonesSource | undefined {
  const { server } = useDesktop();
  const desktop = useMachinesStore()?.desktop;
  const [source, setSource] = useState<PhonesSource>();
  useEffect(() => {
    const own = desktop?.server(machine) ?? server;
    const made = sample
      ? mockPhones()
      : own && createPhonesSource(own, async () => desktop?.reached(machine));
    setSource(made);
    return () => made?.close();
  }, [desktop, server, machine, sample]);
  return source;
}

export const useComputerPhones = () => useContext(Phones);

export const phonesAt = ({ id, name, read }: ComputerPhones): PhonesAt[] =>
  read?.status.status === "available"
    ? [{ id, name, phones: read.status.phones, byHand: read.status.byHand }]
    : [];

/** The names of the phones that are connected to a computer now. */
export function useConnectedPhones(machine: string): string[] {
  const computers = useComputerPhones();
  return useMemo(
    () =>
      phoneRows(computers.filter(({ id }) => id === machine).flatMap(phonesAt))
        .filter(({ device, connectedTo }) => device === "phone" && connectedTo.length)
        .map(({ name }) => name),
    [computers, machine],
  );
}
