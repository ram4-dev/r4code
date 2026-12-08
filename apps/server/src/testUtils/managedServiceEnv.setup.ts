import { Distribution } from "@t3tools/shared/distribution";

// Agents inside a managed service inherit its home and launcher context; CI has neither.
for (const name of Object.values(Distribution.env)) {
  delete process.env[name];
}
