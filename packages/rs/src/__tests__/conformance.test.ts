import { defineArchiveApiConformance } from '@abcd/archiver-core/conformance';
import { createArchiver, rustBackendCapabilities } from '../index.js';

const conformanceFactory = {
  createArchiver,
  name: '@abcd/archiver-rs',
  writableFormats: ['zip', 'tar', 'tar.gz']
} as const;

defineArchiveApiConformance(Object.assign(conformanceFactory, {
  supportsCancellation: rustBackendCapabilities.supportsCancellation
}));
