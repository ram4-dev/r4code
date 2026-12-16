// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import { sanitizeTestResults } from "./redact.ts";
import { REPO_ROOT } from "./state.ts";

export default async function globalTeardown(): Promise<void> {
  await sanitizeTestResults(NodePath.join(REPO_ROOT, "test-results"));
}
