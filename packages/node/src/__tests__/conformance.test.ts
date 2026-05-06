import { defineArchiveApiConformance } from '@abcd/archiver-core/conformance';
import { createArchiver, nodeBackendCapabilities } from '../index.js';

const conformanceFactory = {
  createArchiver,
  name: '@abcd/archiver-node',
  writableFormats: []
} as const;

defineArchiveApiConformance(Object.assign(conformanceFactory, {
  supportsCancellation: nodeBackendCapabilities.supportsCancellation
}));
