import { createProjectMemberEnvironmentAtoms } from "@t3tools/client-runtime/state/projectMembers";

import { connectionAtomRuntime } from "../connection/runtime";

export const projectMemberEnvironment = createProjectMemberEnvironmentAtoms(connectionAtomRuntime);
