import { useSyncExternalStore } from "react";
import type { ImportReviewPair } from "./types";

/**
 * What the owner confirmed as a duplicate on one History row, kept for this
 * app session so History and the review screen agree. Delete is offered only
 * for what is in here: a duplicate flag on its own never offers it.
 */
export interface ConfirmedDuplicates {
  pairs: ImportReviewPair[];
  scan?: { id: number; label: string };
  earlierImport?: { id: number; title: string };
}

type Key = `${number}:${"csv" | "receipt"}:${number}`;
let store: Partial<Record<Key, ConfirmedDuplicates>> = {};
const listeners = new Set<() => void>();

export const confirmationKey = (businessProfileId: number, kind: "csv" | "receipt", id: number): Key => `${businessProfileId}:${kind}:${id}`;

export function setConfirmed(key: Key, next: ConfirmedDuplicates | undefined) {
  const { [key]: _old, ...rest } = store;
  store = next && (next.pairs.length > 0 || next.scan || next.earlierImport) ? { ...rest, [key]: next } : rest;
  listeners.forEach((listener) => listener());
}

export function useConfirmedDuplicates() {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => store,
  );
}
