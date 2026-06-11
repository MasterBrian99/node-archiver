import type { ArchiveBackend, BackendCapabilities } from '@abcd/archiver-core';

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
