import { lstatSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { basename, join } from 'node:path';
import type {
  ArchiveEntryPlan,
  ArchiveManifest,
  ArchivePlan,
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
  const entries = spec.sources.flatMap((source) => sourceToEntryPlans(spec, source));
  const manifest = spec.manifest
    ? {
        ...spec.manifest,
        path: normalizeArchivePath(resolveTemplate(spec.manifest.path, templateContext))
      }
    : undefined;
  const manifestEntry = manifest?.enabled === true ? createManifestEntry(spec, entries, manifest.path) : undefined;
  const plannedEntries = manifestEntry !== undefined ? [...entries, manifestEntry] : entries;

  assertNoDuplicateArchivePaths(plannedEntries);

  return {
    compression: spec.compression,
    deterministic: spec.deterministic,
    entries: plannedEntries,
    format: spec.format,
    manifest,
    outputPath,
    templateContext
  };
}

function sourceToEntryPlans(spec: ArchiveSpec, source: ArchiveSource): ArchiveEntryPlan[] {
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
