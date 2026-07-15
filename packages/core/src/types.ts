import type { Readable } from 'node:stream';

export type ArchiveFormat = 'zip' | 'tar' | 'tar.gz';

export type ArchiveSourceKind = 'file' | 'directory' | 'buffer' | 'text';

export interface ArchiveSourceBase {
  readonly kind: ArchiveSourceKind;
  readonly archivePath?: string | undefined;
  readonly prefix?: string | undefined;
  readonly mode?: number | undefined;
  readonly modifiedAt?: Date | undefined;
}

export interface FileArchiveSource extends ArchiveSourceBase {
  readonly kind: 'file';
  readonly path: string;
}

export interface DirectoryArchiveSource extends ArchiveSourceBase {
  readonly kind: 'directory';
  readonly path: string;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export interface BufferArchiveSource extends ArchiveSourceBase {
  readonly kind: 'buffer';
  readonly data: Uint8Array;
  readonly archivePath: string;
}

export interface TextArchiveSource extends ArchiveSourceBase {
  readonly kind: 'text';
  readonly text: string;
  readonly encoding: BufferEncoding;
  readonly archivePath: string;
}

export type ArchiveSource =
  | FileArchiveSource
  | DirectoryArchiveSource
  | BufferArchiveSource
  | TextArchiveSource;

export interface EntryOptions {
  readonly name?: string | undefined;
  readonly prefix?: string | undefined;
  readonly mode?: number | undefined;
  readonly modifiedAt?: Date | undefined;
}

export interface DirectoryEntryOptions extends EntryOptions {
  readonly include?: readonly string[] | undefined;
  readonly exclude?: readonly string[] | undefined;
}

export interface BufferEntryOptions extends EntryOptions {
  readonly name: string;
}

export interface TextEntryOptions extends EntryOptions {
  readonly name: string;
  readonly encoding?: BufferEncoding | undefined;
}

export interface OutputOptions {
  readonly overwrite?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly variables?: TemplateVariables | undefined;
  readonly onProgress?: ArchiveProgressCallback | undefined;
}

export interface StreamOptions {
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ArchiveProgressCallback | undefined;
}

export interface ManifestSpec {
  readonly enabled: boolean;
  readonly path: string;
  readonly includeFileChecksums: boolean;
}

export interface ArchiveManifestEntry {
  readonly path: string;
  readonly size?: number;
  readonly checksum?: string;
  readonly mode?: number;
  readonly modifiedAt?: string;
}

export interface ArchiveManifest {
  readonly archive: {
    readonly format: ArchiveFormat;
    readonly createdAt: string;
    readonly deterministic: boolean;
  };
  readonly entries: readonly ArchiveManifestEntry[];
}

export interface ArchiveProgressEvent {
  readonly phase: 'planning' | 'writing' | 'complete';
  readonly currentEntry?: string | undefined;
  readonly totalEntries?: number | undefined;
  readonly entriesProcessed: number;
  readonly bytesRead: number;
  readonly bytesWritten: number;
  readonly elapsedMs: number;
}

export type ArchiveProgressCallback = (event: ArchiveProgressEvent) => void;

export interface ArchiveResult {
  readonly format: ArchiveFormat;
  readonly outputPath?: string | undefined;
  readonly entries: number;
  readonly bytesRead: number;
  readonly bytesWritten: number;
  readonly durationMs: number;
  readonly checksum?: string | undefined;
  readonly manifestPath?: string | undefined;
}

export interface TemplateVariables {
  readonly [name: string]: string | number | boolean | Date;
}

export interface TemplateContext {
  readonly builtInVariables: TemplateVariables;
  readonly customVariables: TemplateVariables;
}

export type CompressionLevel =
  | 'store'
  | 'fastest'
  | 'fast'
  | 'balanced'
  | 'best'
  | number;

export type ChecksumAlgorithm = 'sha256' | 'sha512';

export interface BackendCapabilities {
  readonly backend: 'node' | 'rust' | string;
  readonly formats: readonly ArchiveFormat[];
  readonly supportsStreaming: boolean;
  readonly supportsPreview: boolean;
  readonly supportsDeterministic: boolean;
  readonly supportsChecksum: readonly ChecksumAlgorithm[];
  readonly supportsManifest: boolean;
  readonly supportsProgress: boolean;
  readonly supportsCancellation: boolean;
}

export interface ArchiveSpec {
  readonly format: ArchiveFormat;
  readonly compression?: CompressionLevel | undefined;
  readonly sources: readonly ArchiveSource[];
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly deterministic: boolean;
  readonly manifest?: ManifestSpec | undefined;
  readonly checksum?: ChecksumAlgorithm | undefined;
}

export interface ArchiveEntryPlan {
  readonly sourceKind: ArchiveSourceKind;
  readonly sourcePath?: string | undefined;
  readonly sourceData?: Uint8Array | undefined;
  readonly archivePath: string;
  readonly size?: number | undefined;
  readonly mode?: number | undefined;
  readonly modifiedAt?: Date | undefined;
  readonly checksum?: string | undefined;
}

export interface ArchivePlan {
  readonly format: ArchiveFormat;
  readonly compression?: CompressionLevel | undefined;
  readonly outputPath?: string | undefined;
  readonly entries: readonly ArchiveEntryPlan[];
  readonly totalBytes?: number | undefined;
  readonly warnings: readonly string[];
  readonly templateContext: TemplateContext;
  readonly deterministic: boolean;
  readonly manifest?: ManifestSpec | undefined;
  readonly checksum?: ChecksumAlgorithm | undefined;
}

export interface ArchiveBackend {
  readonly capabilities: BackendCapabilities;
  readonly execute: (plan: ArchivePlan, options?: OutputOptions) => Promise<ArchiveResult>;
  readonly stream: (plan: ArchivePlan, options?: StreamOptions) => Promise<Readable>;
}

export interface ArchiveBuilder {
  format(format: ArchiveFormat, options?: { readonly compression?: CompressionLevel }): ArchiveBuilder;
  addFile(path: string, options?: EntryOptions): ArchiveBuilder;
  addDirectory(path: string, options?: DirectoryEntryOptions): ArchiveBuilder;
  addBuffer(buffer: Uint8Array, options: BufferEntryOptions): ArchiveBuilder;
  addText(text: string, options: TextEntryOptions): ArchiveBuilder;
  include(patterns: string | readonly string[]): ArchiveBuilder;
  exclude(patterns: string | readonly string[]): ArchiveBuilder;
  compression(level: CompressionLevel): ArchiveBuilder;
  deterministic(enabled?: boolean): ArchiveBuilder;
  manifest(options?: Partial<ManifestSpec>): ArchiveBuilder;
  checksum(algorithm?: ChecksumAlgorithm): ArchiveBuilder;
  onProgress(callback: ArchiveProgressCallback): ArchiveBuilder;
  toSpec(): ArchiveSpec;
  preview(pathTemplate?: string, options?: OutputOptions): Promise<ArchivePlan>;
  output(pathTemplate: string, options?: OutputOptions): Promise<ArchiveResult>;
  stream(options?: StreamOptions): Promise<Readable>;
}
