import { expect, it } from "@effect/vitest";
import { makeRehearsalPolicy } from "./RehearsalPolicy.ts";

const ALLOWED_EFFECTS = [
  "filesystem.read",
  "filesystem.write.home",
  "http.inbound.listen",
  "process.git.read",
  "sqlite.home",
] as const;

const DENIED_EFFECTS = [
  "provider.probe",
  "provider.turn",
  "provider.override",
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
  "outbox.worker",
  "settlement.sweep",
  "settlement.settleScript",
  "settlement.autoSettle",
  "storageCleanup.run",
  "git.autoPull",
  "git.fetch",
  "git.remotePoll",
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
  "cloud.update",
] as const;

const OUTBOX_EFFECT_TYPES = [
  "provider-thread.rollback",
  "thread-title.generate",
  "checkpoint.capture",
  "thread.settle",
  "workflow.resume",
  "future.unregistered.effect",
] as const;

it("normal mode allows every effect and reports rehearsal false", () => {
  const policy = makeRehearsalPolicy({ active: false, homeDir: "/tmp/r4code-home" });

  expect(policy.active).toBe(false);
  expect(policy.status.rehearsal).toBe(false);
  expect(policy.allows("provider.turn")).toBe(true);
  expect(policy.allows("network.outbound.loopback")).toBe(true);
  expect(policy.allows("future.unregistered.effect")).toBe(true);
  expect(policy.allowsOrchestrationEffect("provider-thread.rollback")).toBe(true);
  expect(policy.allowsOrchestrationEffect("future.unregistered.effect")).toBe(true);
  expect(policy.status.allowedEffects).toContain("provider.probe");
});

it("rehearsal allows only explicitly registered effects and denies everything else", () => {
  const policy = makeRehearsalPolicy({ active: true, homeDir: "/tmp/r4code-home" });

  expect(policy.active).toBe(true);
  expect(policy.status.rehearsal).toBe(true);
  expect(policy.status.homeDir).toBe("/tmp/r4code-home");
  for (const effect of ALLOWED_EFFECTS) {
    expect(policy.allows(effect)).toBe(true);
    expect(policy.status.allowedEffects).toContain(effect);
  }
  for (const effect of DENIED_EFFECTS) {
    expect(policy.allows(effect)).toBe(false);
    expect(policy.status.deniedEffects).toContain(effect);
  }
  expect(policy.allows("future.unregistered.effect")).toBe(false);
  expect(policy.allows("")).toBe(false);
  expect(policy.status.allowedEffects).not.toContain("future.unregistered.effect");
  expect(policy.status.deniedEffects).not.toContain("future.unregistered.effect");
});

it("rehearsal denies every outbox effect type by default", () => {
  const policy = makeRehearsalPolicy({ active: true, homeDir: "/tmp/r4code-home" });

  for (const effectType of OUTBOX_EFFECT_TYPES) {
    expect(policy.allowsOrchestrationEffect(effectType)).toBe(false);
  }
  expect(policy.allowsOrchestrationEffect("")).toBe(false);
});
