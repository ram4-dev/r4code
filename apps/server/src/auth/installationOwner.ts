import { AuthEnvironmentMaintainScope, type AuthEnvironmentScopes } from "@t3tools/contracts";

export const ADMINISTRATIVE_BOOTSTRAP_SUBJECT = "administrative-bootstrap";

export function installationScopes(subject: string, scopes: AuthEnvironmentScopes) {
  switch (subject) {
    case ADMINISTRATIVE_BOOTSTRAP_SUBJECT:
    case "desktop-bootstrap":
    case "reusable-dev-token":
    case "reusable-dev-token-child":
      return scopes;
    default:
      return scopes.filter((scope) => scope !== AuthEnvironmentMaintainScope);
  }
}
