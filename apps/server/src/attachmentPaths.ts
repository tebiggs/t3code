// oxlint-disable effecttsgo/node-builtin-import -- pure synchronous path containment helpers with no Effect context to yield Path from
import * as NodePath from "node:path";
import { isVideoAttachmentFileName } from "@t3tools/contracts/chatAttachment";

// Bump only the formats whose extracted text changed. The original .txt sidecar has no version suffix.
const TEXT_VERSIONS = new Map([
  [".docx", 38],
  [".pptx", 31],
  [".xlsx", 10],
]);

// Agents read these formats themselves. Extracts from earlier releases still go with their attachment.
const RETIRED_TEXT_VERSIONS = new Map([
  [".epub", 27],
  [".ipynb", 12],
  [".odp", 13],
  [".ods", 8],
  [".odt", 25],
  [".rtf", 21],
]);

export function hasVersionedText(extension: string) {
  return TEXT_VERSIONS.has(extension);
}

function textCache(path: string) {
  const extension = NodePath.extname(path).toLowerCase();
  const version = TEXT_VERSIONS.get(extension) ?? RETIRED_TEXT_VERSIONS.get(extension);
  return version === undefined
    ? undefined
    : { base: path.slice(0, -extension.length) + extension, version };
}

export function extractedTextPath(path: string) {
  const cache = textCache(path);
  return cache ? `${cache.base}-v${cache.version}.txt` : `${path}.txt`;
}

export const VIDEO_CONTEXT_MAX_FRAMES = 30;
const VIDEO_CONTEXT_MAX_SHEETS = 8;

export function videoContextPath(path: string) {
  return `${path}-v1.txt`;
}

export function videoFramePath(path: string, index: number) {
  return `${path}.frame-${String(index).padStart(2, "0")}.jpg`;
}

export function videoSheetPath(path: string, index: number) {
  return `${path}.sheet-${index}.jpg`;
}

/** Fixed names, so cleanup never has to read the attachments directory. */
export function videoContextImagePaths(path: string) {
  return [
    ...Array.from({ length: VIDEO_CONTEXT_MAX_FRAMES }, (_, index) =>
      videoFramePath(path, index + 1),
    ),
    ...Array.from({ length: VIDEO_CONTEXT_MAX_SHEETS }, (_, index) =>
      videoSheetPath(path, index + 1),
    ),
  ];
}

export function attachmentStoragePaths(path: string) {
  const paths = [path];
  const cache = textCache(path);
  if (cache) {
    for (let v = cache.version; v >= 2; v--) paths.push(`${cache.base}-v${v}.txt`);
  }
  paths.push(`${path}.txt`);
  if (isVideoAttachmentFileName(path)) {
    paths.push(videoContextPath(path), ...videoContextImagePaths(path));
  }
  return paths;
}

export function normalizeAttachmentRelativePath(rawRelativePath: string): string | null {
  const normalized = NodePath.normalize(rawRelativePath).replace(/^[/\\]+/, "");
  if (normalized.length === 0 || normalized.startsWith("..") || normalized.includes("\0")) {
    return null;
  }
  return normalized.replace(/\\/g, "/");
}

export function resolveAttachmentRelativePath(input: {
  readonly attachmentsDir: string;
  readonly relativePath: string;
}): string | null {
  const normalizedRelativePath = normalizeAttachmentRelativePath(input.relativePath);
  if (!normalizedRelativePath) {
    return null;
  }

  const attachmentsRoot = NodePath.resolve(input.attachmentsDir);
  const filePath = NodePath.resolve(NodePath.join(attachmentsRoot, normalizedRelativePath));
  if (!filePath.startsWith(`${attachmentsRoot}${NodePath.sep}`)) {
    return null;
  }
  return filePath;
}
