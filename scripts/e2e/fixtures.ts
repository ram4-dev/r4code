import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import type { E2eMember, E2eMemberRole, E2eProject, E2eState } from "./state.ts";
import { readE2eState } from "./state.ts";
import { mintMemberPairingUrl, mintOwnerPairingUrl } from "./server-api.ts";

interface E2eFixtures {
  e2e: E2eState;
  project: E2eProject;
  emptyProject: E2eProject;
  members: ReadonlyArray<E2eMember>;
  pairingUrl: string;
  memberPage: (role: E2eMemberRole) => Promise<Page>;
}

export const test = base.extend<E2eFixtures>({
  e2e: async ({ browser }, use) => {
    void browser;
    await use(await readE2eState());
  },
  project: async ({ e2e }, use) => {
    await use(e2e.project);
  },
  emptyProject: async ({ e2e }, use) => {
    await use(e2e.emptyProject);
  },
  members: async ({ e2e }, use) => {
    await use(e2e.members);
  },
  pairingUrl: async ({ e2e }, use) => {
    await use(await mintOwnerPairingUrl(e2e.home, e2e.origin));
  },
  memberPage: async ({ browser, e2e }, use) => {
    const contexts: BrowserContext[] = [];
    try {
      await use(async (role) => {
        const member = e2e.members.find((candidate) => candidate.role === role);
        if (!member) {
          throw new Error(`No E2E member with role "${role}" in state`);
        }
        const pairingUrl = await mintMemberPairingUrl(e2e.home, e2e.origin, member.memberId);
        const context = await browser.newContext({
          baseURL: e2e.origin,
          storageState: { cookies: [], origins: [] },
        });
        contexts.push(context);
        const page = await context.newPage();
        await page.goto(pairingUrl);
        await expect(page.getByTestId("composer-editor")).toBeVisible({ timeout: 30_000 });
        await expect(page).not.toHaveURL(/\/pair(?:\?|$)/);
        return page;
      });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  },
});

export { expect };
