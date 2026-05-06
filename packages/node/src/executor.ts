import type { ArchiveBackend, ArchiveFormat } from '@abcd/archiver-core';

export const nodeBackendCapabilities = {
  backend: 'node',
  formats: ['zip', 'tar', 'tar.gz'],
  supportsCancellation: true,
  supportsChecksum: ['sha256', 'sha512'],
  supportsDeterministic: true,
  supportsManifest: true,
  supportsPreview: true,
  supportsProgress: true,
  supportsStreaming: false
} as const satisfies ArchiveBackend['capabilities'];

export class UnsupportedArchiveExecutionError extends Error {
  constructor(format: string) {
    super(`Archive writing for ${format} is not implemented in @abcd/archiver-node yet.`);
    this.name = 'UnsupportedArchiveExecutionError';
  }
}

export function createNodeBackend(): ArchiveBackend {
  return {
    capabilities: nodeBackendCapabilities,
    execute: async () => {
      throw new UnsupportedArchiveExecutionError('tar');
    },
    stream: async () => {
      throw new Error('Stream output is not implemented in @abcd/archiver-node yet.');
    }
  };
}
