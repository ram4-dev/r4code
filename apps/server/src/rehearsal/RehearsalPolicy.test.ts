import { expect, it } from "@effect/vitest";
import { makeRehearsalPolicy } from "./RehearsalPolicy.ts";

const ALLOWED_EFFECTS = ["filesystem.write.home", "process.git.read"] as const;

const DENIED_EFFECTS = [
  "provider.probe",
  "provider.turn",
  "model.manifest.fetch",
  "workflow.engine",
  "workflow.resume",
  "scheduledTask.fire",
  "webhook.inbound",
  "settlement.sweep",
  "storageCleanup.run",
  "git.autoPull",
  "git.fetch",
  "analytics.record",
  "analytics.flush",
  "analytics.identity",
  "network.outbound",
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
  expect(policy.allows("future.unregistered.effect")).toBe(true);
  expect(policy.allowsOrchestrationEffect("provider-thread.rollback")).toBe(true);
  expect(policy.allowsOrchestrationEffect("future.unregistered.effect")).toBe(true);
  expect(policy.status.allowedEffects).toContain("provider.probe");
});

it("rehearsal allows only explicitly registered effects and denies everything else", () => {
  const policy = makeRehearsalPolicy({ active: true, homeDir: "/tmp/r4code-home" });

  expect(policy.active).toBe(true);
  expect(policy.status.rehearsal).toBe(true);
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
});

it("rehearsal denies every outbox effect type by default", () => {
  const policy = makeRehearsalPolicy({ active: true, homeDir: "/tmp/r4code-home" });

  for (const effectType of OUTBOX_EFFECT_TYPES) {
    expect(policy.allowsOrchestrationEffect(effectType)).toBe(false);
  }
  expect(policy.allowsOrchestrationEffect("")).toBe(false);
});
