import { AuthAccessWriteScope, type EnvironmentId, type WorkflowHook } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT, Var } from "gt-react";
import { CopyIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";

const hookKey = (hook: WorkflowHook) => `${hook.workflow}\0${hook.name}`;

export function WorkflowHooksSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const session = useEnvironmentSessionState(environmentId);
  const hasHookScope = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canManage = hasHookScope && session.data !== null && session.data.projectMember !== true;
  const query = useEnvironmentQuery(
    canManage ? serverEnvironment.workflowHooks({ environmentId, input: {} }) : null,
  );
  const rotate = useAtomCommand(serverEnvironment.rotateWorkflowHook, {
    label: "workflow hook rotate",
  });
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "hook URL",
      unavailableMessage: msg("Clipboard API is unavailable while copying the hook URL."),
      failureMessage: msg("Failed to copy the hook URL to the clipboard."),
    },
  });
  const [rotated, setRotated] = useState<Readonly<Record<string, WorkflowHook>>>({});
  const [rotatingKey, setRotatingKey] = useState<string | null>(null);
  const [noticeKey, setNoticeKey] = useState<string | null>(null);

  if (!canManage) return null;

  const hooks = (query.data ?? []).map((hook) => rotated[hookKey(hook)] ?? hook);
  const rotateHook = async (hook: WorkflowHook) => {
    const key = hookKey(hook);
    const confirmed = await (requestConfirmDialog(
      `${gt`Rotate this hook's token?`}\n${gt`The current path stops working immediately.`}`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed || rotatingKey !== null) return;
    setRotatingKey(key);
    setNoticeKey(null);
    const result = await rotate({
      environmentId,
      input: { workflow: hook.workflow, name: hook.name },
    });
    setRotatingKey(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not rotate hook token`,
            description: String(squashAtomCommandFailure(result)),
          }),
        );
      }
      return;
    }
    setRotated((current) => ({ ...current, [key]: result.value }));
    setNoticeKey(key);
    query.refresh();
  };

  return (
    <section
      aria-labelledby="workflow-hooks-heading"
      className="space-y-3 rounded-lg border p-3"
      data-testid="workflow-hooks-section"
    >
      <div>
        <h2 id="workflow-hooks-heading" className="text-sm font-medium">
          <T>Hooks</T>
        </h2>
        <p className="text-xs text-muted-foreground">
          <T>
            Webhook paths that start workflow runs. Rotating a token makes the previous path stop
            working immediately.
          </T>
        </p>
      </div>
      {query.error !== null && query.data === null ? (
        <p role="alert" className="text-xs text-destructive">
          {query.error}
        </p>
      ) : null}
      {query.data === null && query.error === null ? (
        <p role="status" className="text-xs text-muted-foreground">
          <T>Loading hooks…</T>
        </p>
      ) : null}
      {query.data !== null && hooks.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
          <T>No hooks are registered. Add a webhook trigger to a workflow to get a path.</T>
        </p>
      ) : null}
      {hooks.length === 0 ? null : (
        <ul className="divide-y rounded-md border">
          {hooks.map((hook) => {
            const key = hookKey(hook);
            const url = `${httpBaseUrl ?? ""}${hook.path}`;
            return (
              <li key={key} data-testid="workflow-hook-row" className="space-y-2 p-3">
                <div className="flex items-center gap-2">
                  <p className="min-w-0 flex-1 truncate text-sm font-medium">
                    <Var>{hook.workflow}</Var>
                    <span className="mx-1.5 font-normal text-muted-foreground">/</span>
                    <Var>{hook.name}</Var>
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={gt`Copy hook URL for ${{ workflow: hook.workflow }} ${{ name: hook.name }}`}
                    onClick={() => copyToClipboard(url, undefined)}
                  >
                    <CopyIcon />
                    {isCopied ? <T>Copied</T> : <T>Copy</T>}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={rotatingKey !== null}
                    aria-label={gt`Rotate hook token for ${{ workflow: hook.workflow }} ${{ name: hook.name }}`}
                    onClick={() => void rotateHook(hook)}
                  >
                    <RotateCwIcon />
                    <T context="verb, replace a workflow hook token">Rotate</T>
                  </Button>
                </div>
                <Input
                  readOnly
                  aria-label={gt`Hook path for ${{ workflow: hook.workflow }} ${{ name: hook.name }}`}
                  value={hook.path}
                  onFocus={(event) => event.currentTarget.select()}
                />
                {noticeKey === key ? (
                  <p role="status" className="text-xs text-muted-foreground">
                    <T>The previous path stopped working. Copy the new path for your sender.</T>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
