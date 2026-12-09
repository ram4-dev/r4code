export type ProjectDefaultHostStatus =
  | { readonly kind: "none" }
  | { readonly kind: "ready"; readonly environmentId: string }
  | { readonly kind: "offline"; readonly environmentId: string }
  | { readonly kind: "missing-project"; readonly environmentId: string }
  | { readonly kind: "missing-provider"; readonly environmentId: string }
  | { readonly kind: "unpaired"; readonly environmentId: string };

export interface ProjectDefaultHostEnvironment {
  readonly connected: boolean;
  /** Null while the host has not reported its providers. */
  readonly hasReadyProvider: boolean | null;
}

/**
 * Reads the stored default without ever rewriting it: an offline, unpaired, or incomplete host
 * keeps its place so the choice survives reconnects and re-pairing.
 */
export function resolveProjectDefaultHost(input: {
  readonly defaultEnvironmentId: string | undefined;
  readonly memberEnvironmentIds: ReadonlySet<string>;
  readonly environments: ReadonlyMap<string, ProjectDefaultHostEnvironment>;
}): ProjectDefaultHostStatus {
  const environmentId = input.defaultEnvironmentId;
  if (!environmentId) return { kind: "none" };
  const environment = input.environments.get(environmentId);
  if (!environment) return { kind: "unpaired", environmentId };
  if (!input.memberEnvironmentIds.has(environmentId)) {
    return { kind: "missing-project", environmentId };
  }
  if (!environment.connected) return { kind: "offline", environmentId };
  if (environment.hasReadyProvider === false) return { kind: "missing-provider", environmentId };
  return { kind: "ready", environmentId };
}

export function withProjectDefaultEnvironment(
  defaults: Readonly<Record<string, string>> | undefined,
  projectKey: string,
  environmentId: string | null,
): Record<string, string> {
  const next = { ...defaults };
  if (environmentId === null) delete next[projectKey];
  else next[projectKey] = environmentId;
  return next;
}
