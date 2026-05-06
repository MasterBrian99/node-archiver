import type { Readable } from 'node:stream';
import { createArchivePlan } from './plan.js';
import type {
  ArchiveBackend,
  ArchiveBuilder,
  ArchiveFormat,
  ArchivePlan,
  ArchiveResult,
  ArchiveSource,
  ArchiveSpec,
  BufferEntryOptions,
  CompressionLevel,
  DirectoryEntryOptions,
  EntryOptions,
  ManifestSpec,
  OutputOptions,
  StreamOptions,
  TextEntryOptions
} from './types.js';
import { normalizeArchivePath } from './validation.js';

export class CoreArchiveBuilder implements ArchiveBuilder {
  readonly #backend: ArchiveBackend;
  #format: ArchiveFormat = 'zip';
  #compression: CompressionLevel | undefined;
  #sources: ArchiveSource[] = [];
  #deterministic = false;
  #manifest: ManifestSpec | undefined;

  constructor(backend: ArchiveBackend) {
    this.#backend = backend;
  }

  format(format: ArchiveFormat, options: { readonly compression?: CompressionLevel } = {}): ArchiveBuilder {
    this.#format = format;
    this.#compression = options.compression ?? this.#compression;
    return this;
  }

  addFile(path: string, options: EntryOptions = {}): ArchiveBuilder {
    this.#sources.push({
      archivePath: options.name ? normalizeArchivePath(options.name) : undefined,
      kind: 'file',
      mode: options.mode,
      modifiedAt: options.modifiedAt,
      path,
      prefix: options.prefix
    });
    return this;
  }

  addDirectory(path: string, options: DirectoryEntryOptions = {}): ArchiveBuilder {
    this.#sources.push({
      archivePath: options.name ? normalizeArchivePath(options.name) : undefined,
      kind: 'directory',
      mode: options.mode,
      modifiedAt: options.modifiedAt,
      path,
      prefix: options.prefix
    });
    return this;
  }

  addBuffer(buffer: Uint8Array, options: BufferEntryOptions): ArchiveBuilder {
    this.#sources.push({
      archivePath: normalizeArchivePath(options.name),
      data: buffer,
      kind: 'buffer',
      mode: options.mode,
      modifiedAt: options.modifiedAt,
      prefix: options.prefix
    });
    return this;
  }

  addText(text: string, options: TextEntryOptions): ArchiveBuilder {
    this.#sources.push({
      archivePath: normalizeArchivePath(options.name),
      encoding: options.encoding ?? 'utf8',
      kind: 'text',
      mode: options.mode,
      modifiedAt: options.modifiedAt,
      prefix: options.prefix,
      text
    });
    return this;
  }

  compression(level: CompressionLevel): ArchiveBuilder {
    this.#compression = level;
    return this;
  }

  deterministic(enabled = true): ArchiveBuilder {
    this.#deterministic = enabled;
    return this;
  }

  manifest(options: Partial<ManifestSpec> = {}): ArchiveBuilder {
    this.#manifest = {
      enabled: options.enabled ?? true,
      includeFileChecksums: options.includeFileChecksums ?? false,
      path: options.path ?? 'manifest.json'
    };
    return this;
  }

  toSpec(): ArchiveSpec {
    return Object.freeze({
      compression: this.#compression,
      deterministic: this.#deterministic,
      format: this.#format,
      manifest: this.#manifest,
      sources: Object.freeze([...this.#sources])
    });
  }

  async preview(pathTemplate?: string, options?: OutputOptions) {
    return createArchivePlan(this.toSpec(), pathTemplate, options);
  }

  async output(pathTemplate: string, options?: OutputOptions): Promise<ArchiveResult> {
    const plan = createArchivePlan(this.toSpec(), pathTemplate, options);
    return this.#backend.execute(plan, options);
  }

  async stream(options?: StreamOptions): Promise<Readable> {
    const plan = createArchivePlan(this.toSpec(), undefined, options);
    return this.#backend.stream(plan, options);
  }
}
