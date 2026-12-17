// @effect-diagnostics nodeBuiltinImport:off -- test workers close leaked CI descriptors before rehearsal probes spawn.
import { Distribution } from "@t3tools/shared/distribution";
import * as NodeFS from "node:fs";

// CI runners and terminals can leak high inherited descriptors into test workers; close them as the
// rehearsal supervisor would before tests spawn probes or preload children directly.
const closeInheritedTestFds = () => {
  let entries: ReadonlyArray<string>;
  try {
    entries = NodeFS.readdirSync("/proc/self/fd");
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue;
    const fd = Number(entry);
    if (fd <= 2) continue;
    try {
      const info = NodeFS.readFileSync(`/proc/self/fdinfo/${fd}`, "utf8");
      const match = /^flags:\s+([0-7]+)$/m.exec(info);
      if (match?.[1] === undefined) continue;
      if ((Number.parseInt(match[1], 8) & 0o2000000) === 0) NodeFS.closeSync(fd);
    } catch {
      // The descriptor may have been the transient directory or fdinfo handle.
    }
  }
};
closeInheritedTestFds();

// Agents inside a managed service inherit its home and launcher context; CI has neither.
for (const name of Object.values(Distribution.env)) {
  delete process.env[name];
}
