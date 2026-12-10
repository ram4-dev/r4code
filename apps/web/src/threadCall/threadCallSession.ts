import { ThreadCallController } from "@t3tools/client-runtime/thread-call";
import {
  createThreadCallEnvironmentAtoms,
  createThreadCallTransport,
} from "@t3tools/client-runtime/state/threadCall";
import { useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { createBrowserThreadCallMedia } from "./browserThreadCallMedia";

const threadCallEnvironment = createThreadCallEnvironmentAtoms(connectionAtomRuntime);

/** One call per client, kept across thread switches so the call bar can follow it anywhere. */
export const threadCallController = new ThreadCallController({
  media: createBrowserThreadCallMedia(),
  transport: createThreadCallTransport(
    connectionAtomRuntime,
    appAtomRegistry,
    threadCallEnvironment,
  ),
  now: () => Date.now(),
});

export function useThreadCall() {
  return useSyncExternalStore(threadCallController.subscribe, threadCallController.getSnapshot);
}
