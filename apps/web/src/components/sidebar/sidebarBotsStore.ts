import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

type Listener = () => void;

const knownBotProjects = new Set<string>();
const listenersByKey = new Map<string, Set<Listener>>();
const subscriptionsByKey = new Map<string, (listener: Listener) => () => void>();
let subscriberCount = 0;

export function sidebarBotProjectKey(environmentId: EnvironmentId, projectId: ProjectId): string {
  return `${environmentId}:${projectId}`;
}

export function rememberSidebarBotProject(key: string): void {
  if (knownBotProjects.has(key)) return;
  knownBotProjects.add(key);
  for (const listener of listenersByKey.get(key) ?? []) listener();
}

function subscriptionFor(key: string): (listener: Listener) => () => void {
  const existing = subscriptionsByKey.get(key);
  if (existing !== undefined) return existing;
  const subscription = (listener: Listener) => {
    subscriberCount += 1;
    let listeners = listenersByKey.get(key);
    if (listeners === undefined) {
      listeners = new Set();
      listenersByKey.set(key, listeners);
    }
    listeners.add(listener);
    return () => {
      subscriberCount -= 1;
      listeners.delete(listener);
      if (listeners.size === 0) listenersByKey.delete(key);
      if (subscriberCount === 0) knownBotProjects.clear();
    };
  };
  subscriptionsByKey.set(key, subscription);
  return subscription;
}

export function useSidebarProjectHasBots(key: string): boolean {
  return useSyncExternalStore(
    subscriptionFor(key),
    () => knownBotProjects.has(key),
    () => false,
  );
}
