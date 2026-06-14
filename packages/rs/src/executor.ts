import type { ArchiveBackend, BackendCapabilities } from '@abcd/archiver-core';

interface NativeArchiveEntry {
  sourceKind: string;
  sourcePath: string | undefined;
  sourceData: Buffer | undefined;
  archivePath: string;
  size: number | undefined;
  mode: number | undefined;
  modifiedAt: number | undefined;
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

export const rustBackendCapabilities: BackendCapabilities = {
  backend: 'rust',
  formats: ['zip', 'tar', 'tar.gz'],
  supportsCancellation: true,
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
    execute: async () => {
      throw new Error('Native archive execution is not wired up yet.');
    },
    stream: async () => {
      throw new Error('Native archive execution is not wired up yet.');
    }
  };
}
