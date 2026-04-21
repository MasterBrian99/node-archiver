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
