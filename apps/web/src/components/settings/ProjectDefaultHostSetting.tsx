import {
  resolveProjectDefaultHost,
  withProjectDefaultEnvironment,
  type ProjectDefaultHostEnvironment,
  type ProjectDefaultHostStatus,
} from "@t3tools/client-runtime/state/project-default-environment";
import { type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

const NO_DEFAULT = "none";

export function ProjectDefaultHostSetting({
  projectKey,
  memberEnvironmentIds,
}: {
  projectKey: string;
  memberEnvironmentIds: ReadonlyArray<EnvironmentId>;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const defaultEnvironmentId = useClientSettings(
    (settings) => settings.projectDefaultEnvironments?.[projectKey],
  );

  const hostEnvironments = new Map<string, ProjectDefaultHostEnvironment>();
  for (const environment of environments) {
    const providers = providersByEnvironment.get(environment.environmentId);
    hostEnvironments.set(environment.environmentId, {
      connected: environment.connection.phase === "connected",
      hasReadyProvider: providers
        ? providers.some(
            (provider) => provider.enabled && provider.installed && provider.status === "ready",
          )
        : null,
    });
  }
  const labelCounts = new Map<string, number>();
  for (const environment of environments) {
    labelCounts.set(environment.label, (labelCounts.get(environment.label) ?? 0) + 1);
  }
  const labelOf = (environmentId: string) => {
    const environment = environments.find((entry) => entry.environmentId === environmentId);
    if (!environment) return environmentId;
    return (labelCounts.get(environment.label) ?? 0) > 1
      ? `${environment.label} · ${environmentId.slice(0, 8)}`
      : environment.label;
  };
  const status = resolveProjectDefaultHost({
    defaultEnvironmentId,
    memberEnvironmentIds: new Set(memberEnvironmentIds),
    environments: hostEnvironments,
  });

  const update = (environmentId: string | null) => {
    persistClientSettingsUpdate((current) => ({
      ...current,
      projectDefaultEnvironments: withProjectDefaultEnvironment(
        current.projectDefaultEnvironments,
        projectKey,
        environmentId,
      ),
    })).catch((error) => {
      console.error("Failed to save the default machine", error);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not save the default machine`,
          description: error instanceof Error ? error.message : gt`An error occurred.`,
        }),
      );
    });
  };

  const options = [
    ...new Set([
      ...memberEnvironmentIds,
      ...(defaultEnvironmentId ? [defaultEnvironmentId as EnvironmentId] : []),
    ]),
  ];

  return (
    <SettingsRow
      title={gt`Default machine`}
      description={describeStatus(status, labelOf, gt)}
      resetAction={
        defaultEnvironmentId ? (
          <SettingResetButton
            ariaLabel={gt`Remove the default machine`}
            onClick={() => update(null)}
          />
        ) : null
      }
      control={
        <Select
          value={defaultEnvironmentId ?? NO_DEFAULT}
          onValueChange={(value) => {
            if (typeof value !== "string") return;
            update(value === NO_DEFAULT ? null : value);
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-64" aria-label={gt`Default machine`}>
            <SelectValue>
              {defaultEnvironmentId ? labelOf(defaultEnvironmentId) : gt`No default`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value={NO_DEFAULT}>
              {gt`No default`}
            </SelectItem>
            {options.map((environmentId) => (
              <SelectItem hideIndicator key={environmentId} value={environmentId}>
                {labelOf(environmentId)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

function describeStatus(
  status: ProjectDefaultHostStatus,
  labelOf: (environmentId: string) => string,
  gt: ReturnType<typeof useGT>,
) {
  switch (status.kind) {
    case "none":
      return gt`New threads for this project start on the machine you pick here.`;
    case "ready":
      return gt`${{ machine: labelOf(status.environmentId) }} is connected and hosts new threads.`;
    case "offline":
      return gt`${{ machine: labelOf(status.environmentId) }} is offline. The project stays here and the choice is kept until it reconnects.`;
    case "unpaired":
      return gt`This device is not paired with the default machine. Pair it again and the project returns to it.`;
    case "missing-project":
      return gt`This project is not on ${{ machine: labelOf(status.environmentId) }}. Add it there to use it as the default.`;
    case "missing-provider":
      return gt`${{ machine: labelOf(status.environmentId) }} has no ready provider.`;
  }
}
