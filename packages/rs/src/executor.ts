import { createReadStream, existsSync, statSync } from 'node:fs';
import { mkdtemp as mkdtempCallback, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Readable } from 'node:stream';
import type {
  ArchiveBackend,
  ArchiveEntryPlan,
  ArchivePlan,
  ArchiveProgressEvent,
  ArchiveResult,
  BackendCapabilities,
  OutputOptions,
  StreamOptions
} from '@abcd/archiver-core';

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    const error = new Error('Operation was aborted');
    error.name = 'AbortError';
    throw error;
  }
}

interface NativeArchiveEntry {
  sourceKind: string;
  sourcePath: string | undefined;
  sourceData: Buffer | undefined;
  archivePath: string;
  size: number | undefined;
  mode: number | undefined;
  modifiedAt: number | undefined;
  modifiedAtLocal: NativeLocalDateTime | undefined;
}

interface NativeLocalDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

interface NativeChecksumSpec {
  algorithm: string;
}

interface NativeManifestSpec {
  enabled: boolean;
  path: string;
  includeFileChecksums: boolean;
}

interface NativeArchivePlan {
  format: string;
  outputPath: string | undefined;
  entries: NativeArchiveEntry[];
  deterministic: boolean;
  manifest: NativeManifestSpec | undefined;
  checksum: NativeChecksumSpec | undefined;
}

interface NativeArchiveResult {
  format: string;
  output_path: string;
  entries: number;
  bytes_read: number;
  bytes_written: number;
  duration_ms: number;
  checksum: string | undefined;
  manifest_path: string | undefined;
}

interface NativeModule {
  executeArchive: (plan: NativeArchivePlan, overwrite: boolean) => Promise<NativeArchiveResult>;
  nativeBackendName: () => string;
}

function findNativeBinary(): string {
  const platform = process.platform;
  const arch = process.arch;
  const require = createRequire(import.meta.url);
  const pkgDir = dirname(require.resolve('../package.json'));

  const candidates = [
    join(pkgDir, 'native', 'archiver_rs_native.' + platform + '-' + arch + '-gnu.node'),
    join(pkgDir, 'native', 'archiver_rs_native.' + platform + '-' + arch + '.node'),
    join(pkgDir, 'native', 'target', 'release', 'archiver_rs_native.node'),
    join(process.cwd(), 'packages', 'rs', 'native', 'archiver_rs_native.' + platform + '-' + arch + '-gnu.node'),
    join(pkgDir, 'npm', platform + '-' + arch + '-gnu', 'archiver_rs_native.' + platform + '-' + arch + '-gnu.node'),
    join(pkgDir, 'npm', platform + '-' + arch, 'archiver_rs_native.' + platform + '-' + arch + '.node'),
    join(pkgDir, 'npm', platform + '-' + arch + '-gnu', 'archiver_rs_native.node'),
    join(pkgDir, 'npm', platform + '-' + arch, 'archiver_rs_native.node'),
    join(process.cwd(), 'packages', 'rs', 'npm', platform + '-' + arch + '-gnu', 'archiver_rs_native.' + platform + '-' + arch + '-gnu.node'),
    join(process.cwd(), 'packages', 'rs', 'npm', platform + '-' + arch + '-gnu', 'archiver_rs_native.node'),
  ];

  for (const p of candidates) {
    if (existsSync(p)) {
      return p;
    }
  }

  const available = candidates.map(p => p + ' -> ' + existsSync(p)).join('\n  ');
  throw new Error('Could not find native binary. Checked:\n  ' + available);
}

let nativeModule: NativeModule | undefined;

function getNativeExports(): NativeModule {
  if (nativeModule === undefined) {
    const nativePath = findNativeBinary();
    const require = createRequire(import.meta.url);
    const loaded = require(nativePath);
    nativeModule = loaded as unknown as NativeModule;
  }
  return nativeModule;
}

function planToNative(plan: ArchivePlan): NativeArchivePlan {
  const entries: NativeArchiveEntry[] = plan.entries.map((entry: ArchiveEntryPlan) => {
    const size = entry.size ?? (entry.sourcePath === undefined ? undefined : statSync(entry.sourcePath).size);

    return {
      sourceKind: entry.sourceKind,
      sourcePath: entry.sourcePath,
      sourceData: entry.sourceData !== undefined ? Buffer.from(entry.sourceData.buffer, entry.sourceData.byteOffset, entry.sourceData.byteLength) : undefined,
      archivePath: entry.archivePath,
      size,
      mode: entry.mode,
      modifiedAt: entry.modifiedAt !== undefined ? entry.modifiedAt.getTime() : undefined,
      modifiedAtLocal: entry.modifiedAt !== undefined ? toLocalDateTime(entry.modifiedAt) : undefined
    };
  });

  return {
    format: plan.format,
    outputPath: plan.outputPath,
    entries,
    deterministic: plan.deterministic,
    manifest: plan.manifest
      ? {
          enabled: plan.manifest.enabled,
          path: plan.manifest.path,
          includeFileChecksums: plan.manifest.includeFileChecksums
        }
      : undefined,
    checksum: plan.checksum ? { algorithm: plan.checksum } : undefined
  };
}

function toLocalDateTime(date: Date): NativeLocalDateTime {
  return {
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    month: date.getMonth() + 1,
    second: Math.floor(date.getSeconds() / 2) * 2,
    year: date.getFullYear()
  };
}

export const rustBackendCapabilities: BackendCapabilities = {
  backend: 'rust',
  formats: ['zip', 'tar', 'tar.gz'],
  supportsCancellation: false,
  supportsChecksum: ['sha256', 'sha512'],
  supportsDeterministic: true,
  supportsManifest: true,
  supportsPreview: true,
  supportsProgress: true,
  supportsStreaming: true
};

export class UnsupportedNativeArchiveExecutionError extends Error {
  constructor(format: string) {
    super(`Archive writing for ${format} is not implemented in @abcd/archiver-rs native bindings yet.`);
    this.name = 'UnsupportedNativeArchiveExecutionError';
  }
}

export function createRustBackend(): ArchiveBackend {
  return {
    capabilities: rustBackendCapabilities,
    execute: async (plan: ArchivePlan, options?: OutputOptions): Promise<ArchiveResult> => {
      return executeArchive(plan, options);
    },
    stream: async (plan: ArchivePlan, options?: StreamOptions): Promise<Readable> => {
      return createArchiveStream(plan, options);
    }
  };
}

async function executeArchive(plan: ArchivePlan, options: OutputOptions = {}): Promise<ArchiveResult> {
  throwIfAborted(options.signal);

  const native = getNativeExports();
  const nativePlan = planToNative(plan);
  const startTime = Date.now();

  emitProgress(options, {
    bytesRead: 0,
    bytesWritten: 0,
    elapsedMs: 0,
    entriesProcessed: 0,
    phase: 'writing',
    totalEntries: plan.entries.length
  });

  const resultRaw: any = await native.executeArchive(nativePlan, options.overwrite ?? false);
  const result = {
    checksum: resultRaw.checksum,
    durationMs: resultRaw.durationMs,
    entries: resultRaw.entries,
    bytesRead: resultRaw.bytesRead,
    bytesWritten: resultRaw.bytesWritten,
    format: resultRaw.format as ArchiveResult['format'],
    manifestPath: plan.manifest?.enabled === true ? plan.manifest.path : undefined,
    outputPath: resultRaw.outputPath
  };
  let bytesRead = 0;

  for (const [index, entry] of plan.entries.entries()) {
    bytesRead += entry.size ?? entry.sourceData?.byteLength ?? 0;
    emitProgress(options, {
      bytesRead,
      bytesWritten: 0,
      currentEntry: entry.archivePath,
      elapsedMs: Date.now() - startTime,
      entriesProcessed: Math.min(index + 1, result.entries),
      phase: 'writing',
      totalEntries: plan.entries.length
    });
  }

  emitProgress(options, {
    bytesRead: result.bytesRead,
    bytesWritten: result.bytesWritten,
    elapsedMs: Date.now() - startTime,
    entriesProcessed: result.entries,
    phase: 'complete',
    totalEntries: plan.entries.length
  });

  return result;
}

async function createArchiveStream(plan: ArchivePlan, options: StreamOptions = {}): Promise<Readable> {
  throwIfAborted(options.signal);

  const native = getNativeExports();
  const nativePlan = planToNative(plan);
  let tempDir: string | undefined;

  if (!nativePlan.outputPath) {
    tempDir = await mkdtempCallback(join(tmpdir(), 'archiver-rs-stream-'));
    nativePlan.outputPath = join(tempDir, 'archive.tar');
  }

  try {
    const nativeResult: any = await native.executeArchive(nativePlan, false);

    throwIfAborted(options.signal);

    const stream = createReadStream(nativeResult.outputPath, { signal: options.signal });

    if (tempDir !== undefined) {
      stream.once('close', () => {
        void rm(tempDir, { force: true, recursive: true });
      });
    }

    return stream;
  } catch (error) {
    if (tempDir !== undefined) {
      await rm(tempDir, { force: true, recursive: true });
    }

    throw error;
  }
}

function emitProgress(
  options: Pick<OutputOptions | StreamOptions, 'onProgress'>,
  event: ArchiveProgressEvent
): void {
  options.onProgress?.(event);
}
