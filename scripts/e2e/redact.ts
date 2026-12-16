// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
import JSZip from "jszip";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const REDACTED = "<redacted>";
const BINARY_EXTENSIONS = new Set([
  ".gif",
  ".jpeg",
  ".jpg",
  ".mp3",
  ".mp4",
  ".otf",
  ".pdf",
  ".png",
  ".ttf",
  ".webm",
  ".webp",
  ".woff",
  ".woff2",
  ".zip",
]);

export function redactE2eSecrets(text: string): string {
  return text
    .replace(/(pair#token=)[^&\s"'\\<>]+/gi, `$1${REDACTED}`)
    .replace(/(pair%23token%3D)[^&\s"'\\<>]+/gi, `$1${REDACTED}`)
    .replace(/([?&](?:token|credential|wsTicket|ticket)=)[^&\s"'\\<>]+/gi, `$1${REDACTED}`)
    .replace(
      /("(?:credential|token|sessionToken|pairingToken|wsTicket|ticket)"\s*:\s*")[^"]*"/gi,
      `$1${REDACTED}"`,
    )
    .replace(
      /("name"\s*:\s*"t3_(?:dev_)?session[^"]*"\s*,\s*"value"\s*:\s*")[^"]*"/gi,
      `$1${REDACTED}"`,
    )
    .replace(
      /("value"\s*:\s*")[^"]*"(\s*,\s*"name"\s*:\s*"t3_(?:dev_)?session[^"]*")/gi,
      `$1${REDACTED}"$2`,
    )
    .replace(
      /("name"\s*:\s*"(?:cookie|set-cookie|authorization)"\s*,\s*"value"\s*:\s*")[^"]*"/gi,
      `$1${REDACTED}"`,
    )
    .replace(/(\bt3_(?:dev_)?session[^=;\s"'<>]*=)[^;\s"'<>]+/gi, `$1${REDACTED}`)
    .replace(/(\["(?:cookie|set-cookie|authorization)",\s*")[^"]*"/gi, `$1${REDACTED}"`);
}

function isText(buffer: Buffer): boolean {
  if (buffer.includes(0)) {
    return false;
  }
  return Buffer.from(buffer.toString("utf8"), "utf8").equals(buffer);
}

function isBinaryPath(filePath: string): boolean {
  return BINARY_EXTENSIONS.has(NodePath.extname(filePath).toLowerCase());
}

async function sanitizeZip(filePath: string): Promise<boolean> {
  const zip = await JSZip.loadAsync(await NodeFS.promises.readFile(filePath));
  let changed = false;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || isBinaryPath(name)) {
      continue;
    }
    const buffer = await entry.async("nodebuffer");
    if (!isText(buffer)) {
      continue;
    }
    const text = buffer.toString("utf8");
    const redacted = redactE2eSecrets(text);
    if (redacted !== text) {
      zip.file(name, redacted);
      changed = true;
    }
  }
  if (!changed) {
    return false;
  }
  const output = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await NodeFS.promises.writeFile(filePath, output);
  return true;
}

async function sanitizeFile(filePath: string): Promise<void> {
  if (filePath.endsWith(".zip")) {
    await sanitizeZip(filePath);
    return;
  }
  if (isBinaryPath(filePath)) {
    return;
  }
  const buffer = await NodeFS.promises.readFile(filePath);
  if (!isText(buffer)) {
    return;
  }
  const text = buffer.toString("utf8");
  const redacted = redactE2eSecrets(text);
  if (redacted !== text) {
    await NodeFS.promises.writeFile(filePath, redacted);
  }
}

async function collectFiles(directory: string): Promise<Array<string>> {
  let entries: Array<NodeFS.Dirent>;
  try {
    entries = await NodeFS.promises.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const files: Array<string> = [];
  for (const entry of entries) {
    const entryPath = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(entryPath)));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  return files;
}

export async function sanitizeTestResults(directory: string): Promise<void> {
  for (const filePath of await collectFiles(directory)) {
    try {
      await sanitizeFile(filePath);
    } catch (error) {
      console.error(`Failed to sanitize E2E artifact ${filePath}; removing it: ${String(error)}`);
      await NodeFS.promises.rm(filePath, { force: true });
    }
  }
}
