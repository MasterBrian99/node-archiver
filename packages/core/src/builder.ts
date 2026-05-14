import type { Readable } from 'node:stream';
import { createArchivePlan } from './plan.js';
import type {
  ArchiveBackend,
  ArchiveBuilder,
  ArchiveFormat,
  ArchivePlan,
  ArchiveProgressCallback,
  ArchiveProgressEvent,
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
  #progressCallbacks: ArchiveProgressCallback[] = [];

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
      exclude: options.exclude ?? [],
      include: options.include ?? [],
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

  onProgress(callback: ArchiveProgressCallback): ArchiveBuilder {
    this.#progressCallbacks.push(callback);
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
    return this.#backend.execute(plan, this.#withProgress(options));
  }

  async stream(options?: StreamOptions): Promise<Readable> {
    const plan = createArchivePlan(this.toSpec(), undefined, options);
    return this.#backend.stream(plan, this.#withProgress(options));
  }

  #withProgress<TOptions extends OutputOptions | StreamOptions>(options: TOptions | undefined): TOptions | undefined {
    if (this.#progressCallbacks.length === 0 && options?.onProgress === undefined) {
      return options;
    }

    const optionProgressCallback = options?.onProgress;

    return {
      ...options,
      onProgress: (event: ArchiveProgressEvent) => {
        optionProgressCallback?.(event);

        for (const callback of this.#progressCallbacks) {
          callback(event);
        }
      }
    } as TOptions;
  }
}
