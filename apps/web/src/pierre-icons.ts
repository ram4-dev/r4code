import {
  createFileTreeIconResolver,
  getBuiltInSpriteSheet,
  type FileTreeIcons,
} from "@pierre/trees";
import { VIDEO_FILE_EXTENSIONS } from "@t3tools/shared/video";
import { fileIconPathForMimeType } from "@t3tools/shared/mediaPreview";

import type { ContextChipAccentKind } from "~/lib/contextChipAccents";
import { T3_FILE_ICON_SPRITE } from "@t3tools/mobile-native/pierre-icons";

export interface PierreIconResolution {
  name: string;
  token?: string;
}

const PIERRE_ICON_SPRITE_ID = "t3code-pierre-file-icon-sprite";

export const T3_PIERRE_ICONS = {
  set: "complete",
  colored: true,
  spriteSheet: T3_FILE_ICON_SPRITE,
  byFileName: {
    "package.json": "file-tree-builtin-npm",
    "tsconfig.json": "file-tree-builtin-typescript",
    "agents.md": "t3-file-icon-agents",
    "pnpm-lock.yaml": "t3-file-icon-pnpm",
    "pnpm-lock.yml": "t3-file-icon-pnpm",
    "pnpm-workspace.yaml": "t3-file-icon-pnpm",
    "pnpm-workspace.yml": "t3-file-icon-pnpm",
    "pnpmfile.js": "t3-file-icon-pnpm",
    "pnpmfile.cjs": "t3-file-icon-pnpm",
    "mix.lock": "t3-file-icon-elixir",
    "vitest.config.js": "t3-file-icon-vitest",
    "vitest.config.ts": "t3-file-icon-vitest",
    "vitest.config.mjs": "t3-file-icon-vitest",
    "vitest.config.mts": "t3-file-icon-vitest",
    "vitest.config.cjs": "t3-file-icon-vitest",
    "vitest.config.cts": "t3-file-icon-vitest",
    "vitest.workspace.js": "t3-file-icon-vitest",
    "vitest.workspace.ts": "t3-file-icon-vitest",
    "vitest.workspace.mjs": "t3-file-icon-vitest",
    "vitest.workspace.mts": "t3-file-icon-vitest",
    "rolldown.config.js": "t3-file-icon-rolldown",
    "rolldown.config.ts": "t3-file-icon-rolldown",
    "rolldown.config.mjs": "t3-file-icon-rolldown",
    "rolldown.config.mts": "t3-file-icon-rolldown",
    "rolldown.config.cjs": "t3-file-icon-rolldown",
    "rolldown.config.cts": "t3-file-icon-rolldown",
    ".oxlintrc.jsonc": "file-tree-builtin-oxc",
    "oxlint.config.ts": "file-tree-builtin-oxc",
    "oxlint.config.mts": "file-tree-builtin-oxc",
    ".oxfmtrc.json": "file-tree-builtin-oxc",
    ".oxfmtrc.jsonc": "file-tree-builtin-oxc",
    "oxfmt.config.ts": "file-tree-builtin-oxc",
    "oxfmt.config.mts": "file-tree-builtin-oxc",
  },
  byFileExtension: {
    ...Object.fromEntries(
      VIDEO_FILE_EXTENSIONS.map((extension) => [extension, "t3-file-icon-video"]),
    ),
    "test.js": "t3-file-icon-javascript-test",
    "spec.js": "t3-file-icon-javascript-test",
    "test.jsx": "t3-file-icon-javascript-test",
    "spec.jsx": "t3-file-icon-javascript-test",
    "test.ts": "t3-file-icon-typescript-test",
    "spec.ts": "t3-file-icon-typescript-test",
    "test.tsx": "t3-file-icon-typescript-test",
    "spec.tsx": "t3-file-icon-typescript-test",
    m: "t3-file-icon-objc",
    mm: "t3-file-icon-objc",
    pdf: "t3-file-icon-pdf",
    doc: "t3-file-icon-word",
    docx: "t3-file-icon-word",
    odt: "t3-file-icon-word",
    rtf: "t3-file-icon-word",
    xls: "t3-file-icon-spreadsheet",
    xlsx: "t3-file-icon-spreadsheet",
    ods: "t3-file-icon-spreadsheet",
    csv: "t3-file-icon-spreadsheet",
    tsv: "t3-file-icon-spreadsheet",
    ppt: "t3-file-icon-slides",
    pptx: "t3-file-icon-slides",
    odp: "t3-file-icon-slides",
    epub: "t3-file-icon-epub",
    cs: "t3-file-icon-csharp",
    csx: "t3-file-icon-csharp",
    dart: "t3-file-icon-dart",
    diff: "t3-file-icon-diff",
    patch: "t3-file-icon-diff",
    ex: "t3-file-icon-elixir",
    exs: "t3-file-icon-elixir",
    hs: "t3-file-icon-haskell",
    heic: "file-tree-builtin-image",
    heif: "file-tree-builtin-image",
    lhs: "t3-file-icon-haskell",
    java: "t3-file-icon-java",
    kt: "t3-file-icon-kotlin",
    kts: "t3-file-icon-kotlin",
    lua: "t3-file-icon-lua",
    luau: "t3-file-icon-lua",
    php: "t3-file-icon-php",
    ps1: "t3-file-icon-powershell",
    psm1: "t3-file-icon-powershell",
    psd1: "t3-file-icon-powershell",
    r: "t3-file-icon-r",
    scala: "t3-file-icon-scala",
    toml: "t3-file-icon-toml",
    xml: "t3-file-icon-xml",
    xsd: "t3-file-icon-xml",
    xsl: "t3-file-icon-xml",
    xslt: "t3-file-icon-xml",
  },
} satisfies FileTreeIcons;

const completeIconResolver = createFileTreeIconResolver(T3_PIERRE_ICONS);

const LANGUAGE_EXTENSION_ALIASES: Record<string, string> = {
  bash: "sh",
  csharp: "cs",
  elixir: "ex",
  haskell: "hs",
  javascript: "js",
  jsx: "jsx",
  kotlin: "kt",
  markdown: "md",
  mdx: "mdx",
  plaintext: "txt",
  powershell: "ps1",
  python: "py",
  ruby: "rb",
  rust: "rs",
  shell: "sh",
  shellscript: "sh",
  swift: "swift",
  typescript: "ts",
  tsx: "tsx",
  yaml: "yml",
};

export function basenameOfPath(pathValue: string): string {
  const slashIndex = pathValue.lastIndexOf("/");
  return slashIndex === -1 ? pathValue : pathValue.slice(slashIndex + 1);
}

const LANGUAGE_FILE_NAMES: Record<string, string> = {
  dockerfile: "Dockerfile",
};

export function syntheticFileNameForLanguageId(languageId: string): string {
  const normalized = languageId.toLowerCase();
  const lookup = (names: Record<string, string>) =>
    Object.hasOwn(names, normalized) ? names[normalized] : undefined;
  return lookup(LANGUAGE_FILE_NAMES) ?? `file.${lookup(LANGUAGE_EXTENSION_ALIASES) ?? normalized}`;
}

export function resolvePierreIconForEntry(
  pathValue: string,
  kind: "file" | "directory",
  mimeType?: string,
): PierreIconResolution | null {
  if (kind === "directory") return null;
  const icon = resolveFileIcon(pathValue);
  if (icon?.name === "file-tree-builtin-image" && icon.token === undefined)
    return { ...icon, token: "image" };
  return icon?.token === "default" && mimeType
    ? resolveFileIcon(fileIconPathForMimeType(pathValue, mimeType))
    : icon;
}

function resolveFileIcon(pathValue: string) {
  const icon = completeIconResolver.resolveIcon("file-tree-icon-file", pathValue);
  // @pierre/trees reads extensions from plain objects, so `.constructor` resolves to Object.prototype.
  const token: unknown = icon?.token;
  return token === undefined || typeof token === "string"
    ? icon
    : completeIconResolver.resolveIcon("file-tree-icon-file", "file");
}

const DOCUMENT_CHIP_KINDS: Readonly<Record<string, ContextChipAccentKind>> = {
  "t3-file-icon-pdf": "doc-pdf",
  "t3-file-icon-word": "doc-word",
  "t3-file-icon-spreadsheet": "doc-spreadsheet",
  "t3-file-icon-slides": "doc-slides",
  "t3-file-icon-epub": "doc-epub",
};

export function documentChipKindForFileName(fileName: string) {
  const icon = resolvePierreIconForEntry(fileName, "file");
  return icon ? DOCUMENT_CHIP_KINDS[icon.name] : undefined;
}

export function hasSpecificPierreIconForFileName(fileName: string): boolean {
  return resolvePierreIconForEntry(fileName, "file")?.token !== "default";
}

export function ensurePierreIconSprite(): void {
  if (
    typeof document === "undefined" ||
    !document.body ||
    document.getElementById(PIERRE_ICON_SPRITE_ID)
  )
    return;
  const container = document.createElement("div");
  container.id = PIERRE_ICON_SPRITE_ID;
  container.setAttribute("aria-hidden", "true");
  container.style.position = "absolute";
  container.style.width = "0";
  container.style.height = "0";
  container.style.overflow = "hidden";
  container.style.pointerEvents = "none";
  container.innerHTML = `${getBuiltInSpriteSheet("complete")}${T3_FILE_ICON_SPRITE}`;
  document.body.prepend(container);
}
