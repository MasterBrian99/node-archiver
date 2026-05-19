import { defineArchiveApiConformance } from '@abcd/archiver-core/conformance';
import { describe, expect, it } from 'vitest';
import { createArchiver, nodeBackendCapabilities } from '../index.js';

const conformanceFactory = {
  createArchiver,
  name: '@abcd/archiver-node',
  writableFormats: ['zip', 'tar', 'tar.gz']
} as const;

defineArchiveApiConformance(Object.assign(conformanceFactory, {
  supportsCancellation: nodeBackendCapabilities.supportsCancellation
}));

describe('Node backend capabilities', () => {
  it('reports implemented production features', () => {
    expect(nodeBackendCapabilities).toEqual({
      backend: 'node',
      formats: ['zip', 'tar', 'tar.gz'],
      supportsCancellation: true,
      supportsChecksum: ['sha256', 'sha512'],
      supportsDeterministic: true,
      supportsManifest: true,
      supportsPreview: true,
      supportsProgress: true,
      supportsStreaming: true
    });
  });
});
