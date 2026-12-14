import { createProjectBotsEnvironmentAtoms } from "@t3tools/client-runtime/state/projectBots";

import { connectionAtomRuntime } from "../connection/runtime";

export const projectBotsEnvironment = createProjectBotsEnvironmentAtoms(connectionAtomRuntime);
