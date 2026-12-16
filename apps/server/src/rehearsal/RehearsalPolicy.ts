import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";

const REHEARSAL_ALLOWED_EFFECTS = [
  "filesystem.read",
  "filesystem.write.home",
  "http.inbound.listen",
  "process.git.read",
  "sqlite.home",
] as const;

const REHEARSAL_DENIED_EFFECTS = [
  "provider.probe",
  "provider.turn",
  "provider.override",
  "provider.usage",
  "model.manifest.fetch",
  "workflow.engine",
  "workflow.resume",
  "workflow.forge",
  "workflow.hook",
  "scheduledTask.fire",
  "scheduledTask.webhook",
  "scheduledTask.recipe",
  "webhook.inbound",
  "webhook.inbound.relay",
  "relay.heldHooks",
  "orchestration.botRun",
  "orchestration.checkpoint.capture",
  "orchestration.checkpoint.rollback",
  "outbox.worker",
  "settlement.sweep",
  "settlement.settleScript",
  "settlement.autoSettle",
  "storageCleanup.run",
  "git.autoPull",
  "git.fetch",
  "git.remotePoll",
  "git.prSync",
  "analytics.record",
  "analytics.flush",
  "analytics.identity",
  "network.outbound",
  "network.outbound.loopback",
  "network.outbound.unix",
  "network.dns",
  "process.spawn",
  "process.worker",
  "process.addon",
  "filesystem.write.outside",
  "filesystem.write.symlinkEscape",
  "sqlite.write.outside",
  "sqlite.attach",
  "cloud.update",
  "cloud.link",
  "cloud.tunnel",
  "cloud.serviceLauncher",
  "selfUpdate",
  "tailscale",
  "sourceControl.api",
  "issueTracker.api",
  "speech",
  "terminal",
  "preview",
  "browser",
  "externalLauncher",
  "feedback",
  "hooks.inbound",
] as const;

const REHEARSAL_DENIED_OUTBOX_EFFECT_TYPES = [
  "provider-runtime.continue",
  "provider-session.detach",
  "provider-session.apply-model-selection",
  "provider-session.apply-thread-title",
  "provider-turn.start",
  "provider-turn.interrupt",
  "provider-turn.steer",
  "provider-turn.restart",
  "runtime-request.respond",
  "provider-thread.rollback",
  "checkpoint.capture",
  "scheduled-tasks.cleanup",
  "terminal.cleanup",
  "preview.cleanup",
  "attachment.cleanup",
  "thread-content.purge",
  "thread-title.generate",
  "delegated-tasks.stop",
  "thread.settle",
  "workflow.resume",
] as const;

export interface RehearsalStatus {
  readonly rehearsal: boolean;
  readonly homeDir: string;
  readonly allowedEffects: ReadonlyArray<string>;
  readonly deniedEffects: ReadonlyArray<string>;
}

export interface RehearsalPolicyService {
  readonly active: boolean;
  readonly homeDir: string;
  readonly status: RehearsalStatus;
  readonly allows: (effect: string) => boolean;
  readonly allowsOrchestrationEffect: (effectType: string) => boolean;
}

export class RehearsalPolicy extends Context.Service<RehearsalPolicy, RehearsalPolicyService>()(
  "t3/rehearsal/RehearsalPolicy",
) {}

const allowedEffectSet: ReadonlySet<string> = new Set(REHEARSAL_ALLOWED_EFFECTS);
const allowedOutboxEffectTypeSet: ReadonlySet<string> = new Set();
const deniedOutboxEffectTypeSet: ReadonlySet<string> = new Set(
  REHEARSAL_DENIED_OUTBOX_EFFECT_TYPES,
);

export const makeRehearsalPolicy = (input: {
  readonly active: boolean;
  readonly homeDir: string;
}): RehearsalPolicyService => {
  const status: RehearsalStatus = {
    rehearsal: input.active,
    homeDir: input.homeDir,
    allowedEffects: input.active
      ? [...REHEARSAL_ALLOWED_EFFECTS]
      : [...REHEARSAL_ALLOWED_EFFECTS, ...REHEARSAL_DENIED_EFFECTS],
    deniedEffects: input.active ? [...REHEARSAL_DENIED_EFFECTS] : [],
  };
  const allows = (effect: string) => !input.active || allowedEffectSet.has(effect);
  const allowsOrchestrationEffect = (effectType: string) =>
    !input.active ||
    (allowedOutboxEffectTypeSet.has(effectType) && !deniedOutboxEffectTypeSet.has(effectType));
  return {
    active: input.active,
    homeDir: input.homeDir,
    status,
    allows,
    allowsOrchestrationEffect,
  };
};

export const layer = (policy: RehearsalPolicyService) =>
  Layer.succeed(RehearsalPolicy, RehearsalPolicy.of(policy));

export const activePolicy = Effect.gen(function* () {
  const policy = yield* Effect.serviceOption(RehearsalPolicy);
  if (Option.isSome(policy) && policy.value.active) return policy.value;
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isSome(config) && config.value.rehearsal) {
    return makeRehearsalPolicy({ active: true, homeDir: config.value.baseDir });
  }
  return undefined;
});

export const isRehearsalActive = Effect.map(activePolicy, (policy) => policy !== undefined);
