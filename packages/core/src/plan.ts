import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, relative } from 'node:path';
import type {
  ArchiveEntryPlan,
  ArchiveManifest,
  ArchivePlan,
  DirectoryArchiveSource,
  ArchiveSource,
  ArchiveSpec,
  OutputOptions,
  TemplateContext
} from './types.js';
import { createTemplateContext, resolveTemplate } from './templates.js';
import { assertNoDuplicateArchivePaths, joinArchivePath, normalizeArchivePath } from './validation.js';

const DEFAULT_FILE_MODE = 0o644;
const DETERMINISTIC_DATE = new Date(0);

export interface CreateArchivePlanOptions extends OutputOptions {
  readonly templateContext?: TemplateContext | undefined;
}

export function createArchivePlan(
  spec: ArchiveSpec,
  pathTemplate?: string,
  options: CreateArchivePlanOptions = {}
): ArchivePlan {
  const templateContext = options.templateContext ?? createTemplateContext(options.variables);
  const outputPath = pathTemplate === undefined ? undefined : resolveTemplate(pathTemplate, templateContext);
  const entries = applyBuilderFilters(spec.sources.flatMap((source) => sourceToEntryPlans(spec, source)), spec);
  const manifest = spec.manifest
    ? {
        ...spec.manifest,
        path: normalizeArchivePath(resolveTemplate(spec.manifest.path, templateContext))
      }
    : undefined;
  const entriesForManifest =
    manifest?.enabled === true && manifest.includeFileChecksums
      ? entries.map((entry) => withEntryChecksum(entry))
      : entries;
  const manifestEntries = spec.deterministic
    ? sortArchiveEntries(entriesForManifest)
    : entriesForManifest;
  const manifestEntry = manifest?.enabled === true ? createManifestEntry(spec, manifestEntries, manifest.path) : undefined;
  const plannedEntries =
    manifestEntry !== undefined
      ? [...manifestEntries, manifestEntry]
      : manifestEntries;
  const sortedEntries = spec.deterministic
    ? sortArchiveEntries(plannedEntries)
    : plannedEntries;

  assertNoDuplicateArchivePaths(sortedEntries);

  return {
    checksum: spec.checksum,
    compression: spec.compression,
    deterministic: spec.deterministic,
    entries: sortedEntries,
    format: spec.format,
    manifest,
    outputPath,
    templateContext,
    totalBytes: sumKnownBytes(sortedEntries),
    warnings: []
  };
}

function sortArchiveEntries(entries: readonly ArchiveEntryPlan[]): ArchiveEntryPlan[] {
  return [...entries].sort((left, right) => left.archivePath.localeCompare(right.archivePath));
}

function sourceToEntryPlans(spec: ArchiveSpec, source: ArchiveSource): ArchiveEntryPlan[] {
  if (source.kind === 'directory') {
    return expandDirectorySource(spec, source);
  }

  return [sourceToEntryPlan(spec, source)];
}

function sourceToEntryPlan(spec: ArchiveSpec, source: ArchiveSource): ArchiveEntryPlan {
  const archivePath = archivePathForSource(source);
  const fileStats = source.kind === 'file' ? statFileSource(source.path) : undefined;

  return {
    archivePath,
    mode: source.mode ?? modeForSource(spec, fileStats),
    modifiedAt: source.modifiedAt ?? modifiedAtForSource(spec, fileStats),
    size: sizeForSource(source, fileStats),
    sourceData: sourceDataForSource(source),
    sourceKind: source.kind,
    sourcePath: 'path' in source ? source.path : undefined
  };
}

function statFileSource(path: string): Stats {
  const stats = lstatSync(path);

  if (!stats.isFile()) {
    throw new Error(`Archive source is not a regular file: ${path}`);
  }

  return stats;
}

function expandDirectorySource(spec: ArchiveSpec, source: DirectoryArchiveSource): ArchiveEntryPlan[] {
  const rootPath = source.path;
  const rootStats = lstatSync(rootPath);

  if (!rootStats.isDirectory()) {
    throw new Error(`Archive source is not a directory: ${rootPath}`);
  }

  const entries: ArchiveEntryPlan[] = [];
  const archiveRoot = archivePathForSource(source);

  for (const discovered of discoverFiles(rootPath)) {
    const relativeArchivePath = toArchiveRelativePath(relative(rootPath, discovered.path));

    if (!matchesFilters(relativeArchivePath, source.include, source.exclude)) {
      continue;
    }

    entries.push({
      archivePath: joinArchivePath(archiveRoot, relativeArchivePath),
      mode: source.mode ?? (spec.deterministic ? DEFAULT_FILE_MODE : discovered.mode),
      modifiedAt: source.modifiedAt ?? (spec.deterministic ? DETERMINISTIC_DATE : discovered.modifiedAt),
      size: discovered.size,
      sourceKind: 'file',
      sourcePath: discovered.path
    });
  }

  return entries;
}

interface DiscoveredFile {
  readonly path: string;
  readonly size: number;
  readonly mode: number;
  readonly modifiedAt: Date;
}

function discoverFiles(rootPath: string): DiscoveredFile[] {
  const entries: DiscoveredFile[] = [];
  const names = readdirSync(rootPath, { withFileTypes: true })
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  for (const name of names) {
    const entryPath = join(rootPath, name);
    const stats = lstatSync(entryPath);

    if (stats.isDirectory()) {
      entries.push(...discoverFiles(entryPath));
      continue;
    }

    if (!stats.isFile()) {
      continue;
    }

    entries.push({
      mode: stats.mode & 0o777,
      modifiedAt: stats.mtime,
      path: entryPath,
      size: stats.size
    });
  }

  return entries;
}

function archivePathForSource(source: ArchiveSource): string {
  if (source.archivePath) {
    return joinArchivePath(source.prefix, source.archivePath);
  }

  if ('path' in source) {
    return joinArchivePath(source.prefix, basename(source.path.replace(/\\/g, '/')));
  }

  return normalizeArchivePath(source.prefix ?? source.kind);
}

function sizeForSource(source: ArchiveSource, fileStats?: Stats): number | undefined {
  if (source.kind === 'file') {
    return fileStats?.size;
  }

  if (source.kind === 'buffer') {
    return source.data.byteLength;
  }

  if (source.kind === 'text') {
    return Buffer.byteLength(source.text, source.encoding);
  }

  return undefined;
}

function modeForSource(spec: ArchiveSpec, fileStats?: Stats): number | undefined {
  if (spec.deterministic) {
    return DEFAULT_FILE_MODE;
  }

  return fileStats === undefined ? undefined : fileStats.mode & 0o777;
}

function modifiedAtForSource(spec: ArchiveSpec, fileStats?: Stats): Date | undefined {
  if (spec.deterministic) {
    return DETERMINISTIC_DATE;
  }

  return fileStats?.mtime;
}

function sourceDataForSource(source: ArchiveSource): Uint8Array | undefined {
  if (source.kind === 'buffer') {
    return source.data;
  }

  if (source.kind === 'text') {
    return Buffer.from(source.text, source.encoding);
  }

  return undefined;
}

function createManifestEntry(
  spec: ArchiveSpec,
  entries: readonly ArchiveEntryPlan[],
  path: string
): ArchiveEntryPlan {
  const manifest: ArchiveManifest = {
    archive: {
      createdAt: (spec.deterministic ? new Date(0) : new Date()).toISOString(),
      deterministic: spec.deterministic,
      format: spec.format
    },
    entries: entries.map((entry) => ({
      ...(entry.checksum === undefined ? {} : { checksum: entry.checksum }),
      ...(entry.mode === undefined ? {} : { mode: entry.mode }),
      ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt.toISOString() }),
      path: entry.archivePath,
      ...(entry.size === undefined ? {} : { size: entry.size })
    }))
  };
  const sourceData = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    archivePath: path,
    modifiedAt: spec.deterministic ? new Date(0) : undefined,
    size: sourceData.byteLength,
    sourceData,
    sourceKind: 'text'
  };
}

function withEntryChecksum(entry: ArchiveEntryPlan): ArchiveEntryPlan {
  return {
    ...entry,
    checksum: checksumEntryData(entry)
  };
}

function checksumEntryData(entry: ArchiveEntryPlan): string {
  const hash = createHash('sha256');

  if (entry.sourceData !== undefined) {
    hash.update(entry.sourceData);
    return hash.digest('hex');
  }

  if (entry.sourcePath === undefined) {
    hash.update(Buffer.alloc(0));
    return hash.digest('hex');
  }

  const file = openSync(entry.sourcePath, 'r');
  const buffer = Buffer.allocUnsafe(64 * 1024);

  try {
    for (;;) {
      const bytesRead = readSync(file, buffer, 0, buffer.byteLength, null);

      if (bytesRead === 0) {
        break;
      }

      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(file);
  }

  return hash.digest('hex');
}

function applyBuilderFilters(entries: readonly ArchiveEntryPlan[], spec: ArchiveSpec): ArchiveEntryPlan[] {
  return entries.filter((entry) => matchesFilters(entry.archivePath, spec.include, spec.exclude));
}

function matchesFilters(path: string, include: readonly string[], exclude: readonly string[]): boolean {
  const normalizedPath = toArchiveRelativePath(path);

  if (include.length > 0 && !include.some((pattern) => matchesGlob(normalizedPath, pattern))) {
    return false;
  }

  return !exclude.some((pattern) => matchesGlob(normalizedPath, pattern));
}

function matchesGlob(path: string, pattern: string): boolean {
  const normalizedPattern = normalizeGlobPattern(pattern);
  const expression = globToRegExp(normalizedPattern);

  if (expression.test(path)) {
    return true;
  }

  return !normalizedPattern.includes('/') && expression.test(basename(path));
}

function normalizeGlobPattern(pattern: string): string {
  const normalized = pattern.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '').trim();

  if (normalized.endsWith('/')) {
    return `${normalized}**`;
  }

  return normalized;
}

function globToRegExp(pattern: string): RegExp {
  let output = '^';

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    const next = pattern[index + 1];
    const nextNext = pattern[index + 2];

    if (char === undefined) {
      continue;
    }

    if (char === '*' && next === '*' && nextNext === '/') {
      output += '(?:.*/)?';
      index += 2;
      continue;
    }

    if (char === '*' && next === '*') {
      output += '.*';
      index += 1;
      continue;
    }

    if (char === '*') {
      output += '[^/]*';
      continue;
    }

    if (char === '?') {
      output += '[^/]';
      continue;
    }

    output += escapeRegExp(char);
  }

  return new RegExp(`${output}$`);
}

function escapeRegExp(char: string): string {
  return /[\\^$+?.()|[\]{}]/.test(char) ? `\\${char}` : char;
}

function toArchiveRelativePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+/g, '/');
}

function sumKnownBytes(entries: readonly ArchiveEntryPlan[]): number | undefined {
  let total = 0;

  for (const entry of entries) {
    if (entry.size === undefined) {
      return undefined;
    }

    total += entry.size;
  }

  return total;
}
