export { CoreArchiveBuilder } from './builder.js';
export { createArchivePlan } from './plan.js';
export type { CreateArchivePlanOptions } from './plan.js';
export { createTemplateContext, resolveTemplate, TemplateResolutionError } from './templates.js';
export {
  ArchiveValidationError,
  assertNoDuplicateArchivePaths,
  joinArchivePath,
  normalizeArchivePath
} from './validation.js';
export type {
  ArchiveBackend,
  ArchiveBuilder,
  ArchiveEntryPlan,
  ArchiveFormat,
  ArchiveManifest,
  ArchiveManifestEntry,
  ArchivePlan,
  ArchiveProgressCallback,
  ArchiveProgressEvent,
  ArchiveResult,
  ArchiveSource,
  ArchiveSourceKind,
  ArchiveSpec,
  BackendCapabilities,
  BufferEntryOptions,
  ChecksumAlgorithm,
  CompressionLevel,
  DirectoryEntryOptions,
  EntryOptions,
  ManifestSpec,
  OutputOptions,
  StreamOptions,
  TemplateContext,
  TemplateVariables,
  TextEntryOptions
} from './types.js';
