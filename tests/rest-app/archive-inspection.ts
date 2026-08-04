import { gunzipSync, inflateRawSync } from 'node:zlib';
import type { ArchiveFormat } from '@abcd/archiver-core';

export interface ArchiveEntryMetadata {
  readonly path: string;
  readonly mode?: number | undefined;
  readonly modifiedAtEpochSeconds?: number | undefined;
}

export interface ArchiveInspection {
  readonly entryNames: readonly string[];
  readonly entries: readonly ArchiveEntryMetadata[];
  readonly textEntries: Readonly<Record<string, string>>;
}

export function inspectArchive(archive: Buffer, format: ArchiveFormat, textEntryNames: readonly string[] = []): ArchiveInspection {
  if (format === 'zip') {
    return inspectZip(archive, textEntryNames);
  }

  return inspectTar(format === 'tar.gz' ? gunzipSync(archive) : archive, textEntryNames);
}

function inspectZip(archive: Buffer, textEntryNames: readonly string[]): ArchiveInspection {
  const records = readZipCentralDirectory(archive);
  const textEntries: Record<string, string> = {};

  for (const record of records) {
    if (!textEntryNames.includes(record.path)) {
      continue;
    }

    const localNameLength = archive.readUInt16LE(record.localHeaderOffset + 26);
    const localExtraLength = archive.readUInt16LE(record.localHeaderOffset + 28);
    const dataStart = record.localHeaderOffset + 30 + localNameLength + localExtraLength;
    const compressedData = archive.subarray(dataStart, dataStart + record.compressedSize);

    if (record.method === 0) {
      textEntries[record.path] = compressedData.toString('utf8');
    } else if (record.method === 8) {
      textEntries[record.path] = inflateRawSync(compressedData).toString('utf8');
    } else {
      throw new Error(`Unsupported ZIP compression method: ${record.method}`);
    }
  }

  return {
    entries: records.map((record) => ({
      mode: record.mode,
      modifiedAtEpochSeconds: zipModifiedAtEpochSeconds(record.dosDate, record.dosTime),
      path: record.path
    })),
    entryNames: records.map((record) => record.path),
    textEntries
  };
}

interface ZipCentralDirectoryRecord {
  readonly compressedSize: number;
  readonly dosDate: number;
  readonly dosTime: number;
  readonly localHeaderOffset: number;
  readonly method: number;
  readonly mode: number;
  readonly path: string;
}

function readZipCentralDirectory(archive: Buffer): ZipCentralDirectoryRecord[] {
  const endOffset = findEndOfCentralDirectory(archive);
  const entryCount = archive.readUInt16LE(endOffset + 10);
  const centralDirectoryOffset = archive.readUInt32LE(endOffset + 16);
  const records: ZipCentralDirectoryRecord[] = [];
  let offset = centralDirectoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory header.');
    }

    const method = archive.readUInt16LE(offset + 10);
    const dosTime = archive.readUInt16LE(offset + 12);
    const dosDate = archive.readUInt16LE(offset + 14);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const mode = archive.readUInt32LE(offset + 38) >>> 16;
    const localHeaderOffset = archive.readUInt32LE(offset + 42);
    const path = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');

    records.push({
      compressedSize,
      dosDate,
      dosTime,
      localHeaderOffset,
      method,
      mode,
      path
    });

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return records;
}

function findEndOfCentralDirectory(archive: Buffer): number {
  for (let offset = archive.byteLength - 22; offset >= 0; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      return offset;
    }
  }

  throw new Error('ZIP archive has no end of central directory record.');
}

function zipModifiedAtEpochSeconds(dosDate: number, dosTime: number): number {
  const day = dosDate & 0b11111;
  const hour = dosTime >>> 11;
  const minute = (dosTime >>> 5) & 0b111111;
  const month = (dosDate >>> 5) & 0b1111;
  const second = (dosTime & 0b11111) * 2;
  const year = 1980 + (dosDate >>> 9);

  return Math.floor(new Date(year, month - 1, day, hour, minute, second).getTime() / 1000);
}

function inspectTar(tar: Buffer, textEntryNames: readonly string[]): ArchiveInspection {
  const entries: ArchiveEntryMetadata[] = [];
  const textEntries: Record<string, string> = {};
  let offset = 0;

  while (offset + 512 <= tar.byteLength) {
    const header = tar.subarray(offset, offset + 512);

    if (header.every((byte) => byte === 0)) {
      return {
        entries,
        entryNames: entries.map((entry) => entry.path),
        textEntries
      };
    }

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const path = prefix.length > 0 ? `${prefix}/${name}` : name;
    const size = readTarOctal(header, 124, 12);
    const dataStart = offset + 512;

    entries.push({
      mode: readTarOctal(header, 100, 8),
      modifiedAtEpochSeconds: readTarOctal(header, 136, 12),
      path
    });

    if (textEntryNames.includes(path)) {
      textEntries[path] = tar.subarray(dataStart, dataStart + size).toString('utf8');
    }

    offset += 512 + Math.ceil(size / 512) * 512;
  }

  throw new Error('TAR archive ended without a zero block.');
}

function readTarString(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);

  return field.subarray(0, end === -1 ? field.byteLength : end).toString('utf8');
}

function readTarOctal(header: Buffer, start: number, length: number): number {
  const raw = readTarString(header, start, length).trim();

  return raw.length === 0 ? 0 : Number.parseInt(raw, 8);
}
