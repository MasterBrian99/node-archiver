import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { ArchiveFormat, ArchiveManifest, ArchiveProgressEvent } from '@abcd/archiver-core';
import { createRustBackend } from '@abcd/archiver-rs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inspectArchive } from './archive-inspection.js';
import { createRestArchiverApp, type RestArchiverApp } from './app.js';

const BACKENDS = ['node', 'rust'] as const;
const FORMATS = ['zip', 'tar', 'tar.gz'] as const satisfies readonly ArchiveFormat[];

let app: RestArchiverApp;
let baseUrl: string;

describe('REST app archive integration', () => {
  beforeAll(async () => {
    app = await createRestArchiverApp(await mkdtemp(join(tmpdir(), 'archiver-rest-app-')));
    await new Promise<void>((resolve) => {
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const address = app.server.address() as AddressInfo;
    baseUrl = `http://${address.address}:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      app.server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    await app.cleanup();
  });

  for (const backend of BACKENDS) {
    for (const format of FORMATS) {
      it(`writes ${format} filesystem archives through HTTP using the ${backend} backend`, async () => {
        const payload = await postJson<FilesystemPayload>(
          `${baseUrl}/archives/${backend}/${format}/filesystem?checksum=sha256&entryChecksums=true`
        );

        expect(payload.result).toMatchObject({
          entries: 6,
          format,
          manifestPath: 'meta/manifest.json'
        });
        expect(payload.outputExists).toBe(true);
        expect(payload.result.checksum).toBe(payload.archive.sha256);
        expect(payload.result.checksum).toMatch(/^[a-f0-9]{64}$/);
        expect(payload.archive.sha512).toMatch(/^[a-f0-9]{128}$/);
        expect([...payload.archive.entryNames].sort()).toEqual([
          'buffer.bin',
          'bundle/dir/nested/child.txt',
          'bundle/dir/root.txt',
          'file.txt',
          'meta/manifest.json',
          'text.txt'
        ]);
        expect(payload.manifest.archive).toEqual({
          createdAt: new Date(0).toISOString(),
          deterministic: true,
          format
        });
        expect(payload.manifest.entries.map((entry) => entry.path)).toEqual([
          'buffer.bin',
          'bundle/dir/nested/child.txt',
          'bundle/dir/root.txt',
          'file.txt',
          'text.txt'
        ]);
        expect(payload.manifest.entries.every((entry) => entry.path.includes('\\') === false)).toBe(true);
        expect(payload.manifest.entries.every((entry) => entry.mode === 0o644)).toBe(true);
        expect(payload.manifest.entries.every((entry) => entry.modifiedAt === new Date(0).toISOString())).toBe(true);
        expect(payload.manifest.entries.every((entry) => /^[a-f0-9]{64}$/.test(entry.checksum ?? ''))).toBe(true);
        expectProgressCounters(payload.progress, payload.result.entries, ['text.txt', 'bundle/dir/root.txt']);
      });

      it(`streams ${format} archives through HTTP using the ${backend} backend`, async () => {
        const response = await fetch(`${baseUrl}/archives/${backend}/${format}/stream`);
        const archive = Buffer.from(await response.arrayBuffer());
        const inspection = inspectArchive(archive, format);

        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('application/octet-stream');
        expect(response.headers.get('x-archive-format')).toBe(format);
        expect(response.headers.get('content-disposition')).toContain(`archive.${format}`);
        expect(archive.byteLength).toBeGreaterThan(0);
        expect([...inspection.entryNames].sort()).toEqual([
          'buffer.bin',
          'bundle/dir/nested/child.txt',
          'bundle/dir/root.txt',
          'file.txt',
          'text.txt'
        ]);
      });
    }

    it(`previews validation and no-write behavior through HTTP using the ${backend} backend`, async () => {
      const payload = await postJson<PreviewPayload>(`${baseUrl}/archives/${backend}/zip/preview`);

      expect(payload.outputExists).toBe(false);
      expect(payload.plan.outputPath).toContain('preview-1.0.0.zip');
      expect(payload.plan.manifest.path).toBe('meta/1.0.0/manifest.json');
      expect(payload.plan.warnings).toEqual([]);
      expect(payload.plan.entries.map((entry) => entry.archivePath)).toEqual([
        'bundle/dir/nested/child.txt',
        'bundle/dir/root.txt',
        'file.txt',
        'meta/1.0.0/manifest.json',
        'text.txt'
      ]);
      expect(payload.plan.templateContext.customVariables).toEqual({ version: '1.0.0' });
    });

    it(`returns REST validation errors before writing using the ${backend} backend`, async () => {
      for (const scenario of ['duplicate', 'missing-source', 'non-file-source', 'unsafe-path', 'invalid-template']) {
        const response = await fetch(`${baseUrl}/archives/${backend}/zip/preview?scenario=${scenario}`, { method: 'POST' });
        const body = await response.json() as { readonly error: string; readonly name: string };

        expect(response.status, scenario).toBe(422);
        expect(body.error.length, scenario).toBeGreaterThan(0);
      }

      const overwriteResponse = await fetch(`${baseUrl}/archives/${backend}/zip/filesystem?scenario=no-overwrite`, { method: 'POST' });
      const overwriteBody = await overwriteResponse.json() as { readonly preservedContent: string };

      expect(overwriteResponse.status).toBe(422);
      expect(overwriteBody.preservedContent).toBe('existing archive');

      const unsupportedResponse = await fetch(`${baseUrl}/archives/${backend}/rar/preview`, { method: 'POST' });
      const unsupportedBody = await unsupportedResponse.json() as { readonly error: string };

      expect(unsupportedResponse.status).toBe(400);
      expect(unsupportedBody.error).toContain('Unsupported archive format');
    });

    it(`writes manifests without per-entry checksums through HTTP using the ${backend} backend`, async () => {
      const payload = await postJson<FilesystemPayload>(
        `${baseUrl}/archives/${backend}/tar/filesystem?checksum=sha512&entryChecksums=false`
      );

      expect(payload.result.checksum).toBe(payload.archive.sha512);
      expect(payload.result.checksum).toMatch(/^[a-f0-9]{128}$/);
      expect(payload.manifest.entries.every((entry) => entry.checksum === undefined)).toBe(true);
    });

    it(`reports ordered progress for a larger HTTP request using the ${backend} backend`, async () => {
      const payload = await postJson<ProgressPayload>(`${baseUrl}/archives/${backend}/zip/progress`);

      expect(payload.result.entries).toBe(2);
      expectProgressCounters(payload.progress, payload.result.entries, ['large/a.bin', 'large/b.bin']);
      expect(payload.progress.some((event) => event.currentEntry === 'large/a.bin')).toBe(true);
      expect(payload.progress.some((event) => event.currentEntry === 'large/b.bin')).toBe(true);
    });
  }

  it('propagates HTTP client aborts into backend cancellation when supported', async () => {
    const id = randomUUID();
    const controller = new AbortController();
    const request = fetch(`${baseUrl}/archives/node/zip/cancel?id=${id}`, {
      method: 'POST',
      signal: controller.signal
    });

    setTimeout(() => {
      controller.abort();
    }, 20);

    await expect(request).rejects.toThrow();
    await waitForAbortStatus(id);

    const status = await postJson<CancelStatusPayload>(`${baseUrl}/archives/node/zip/cancel-status?id=${id}`);

    expect(status.started).toBe(true);
    expect(status.files.find((file) => file.format === 'zip')?.exists).toBe(false);
  });

  it('documents cancellation skips through backend capabilities', async () => {
    if (createRustBackend().capabilities.supportsCancellation) {
      return;
    }

    const response = await fetch(`${baseUrl}/archives/rust/zip/cancel?id=${randomUUID()}`, { method: 'POST' });
    const body = await response.json() as { readonly skipped: boolean };

    expect(response.status).toBe(501);
    expect(body.skipped).toBe(true);
  });
});

interface FilesystemPayload {
  readonly archive: {
    readonly entryNames: readonly string[];
    readonly metadata: readonly { readonly mode?: number | undefined; readonly path: string }[];
    readonly sha256: string;
    readonly sha512: string;
  };
  readonly manifest: ArchiveManifest;
  readonly outputExists: boolean;
  readonly progress: readonly ArchiveProgressEvent[];
  readonly result: {
    readonly entries: number;
    readonly format: ArchiveFormat;
    readonly manifestPath?: string | undefined;
    readonly checksum?: string | undefined;
  };
}

interface PreviewPayload {
  readonly outputExists: boolean;
  readonly plan: {
    readonly entries: readonly { readonly archivePath: string }[];
    readonly manifest: { readonly path: string };
    readonly outputPath: string;
    readonly templateContext: { readonly customVariables: Record<string, unknown> };
    readonly warnings: readonly string[];
  };
}

interface CancelStatusPayload {
  readonly files: readonly { readonly exists: boolean; readonly format: ArchiveFormat }[];
  readonly started: boolean;
}

interface ProgressPayload {
  readonly progress: readonly ArchiveProgressEvent[];
  readonly result: {
    readonly entries: number;
  };
}

async function postJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { method: 'POST' });
  const body = await response.json() as T;

  expect(response.ok).toBe(true);
  return body;
}

function expectProgressCounters(
  events: readonly ArchiveProgressEvent[],
  totalEntries: number,
  expectedCurrentEntries: readonly string[] = []
): void {
  expect(events[0]?.phase).toBe('writing');
  expect(events.at(-1)).toMatchObject({
    entriesProcessed: totalEntries,
    phase: 'complete',
    totalEntries
  });

  let previousEntriesProcessed = 0;
  let previousBytesRead = 0;
  let previousBytesWritten = 0;

  for (const event of events) {
    expect(event.totalEntries).toBe(totalEntries);
    expect(event.entriesProcessed).toBeGreaterThanOrEqual(previousEntriesProcessed);
    expect(event.bytesRead).toBeGreaterThanOrEqual(previousBytesRead);
    expect(event.bytesWritten).toBeGreaterThanOrEqual(previousBytesWritten);
    previousEntriesProcessed = event.entriesProcessed;
    previousBytesRead = event.bytesRead;
    previousBytesWritten = event.bytesWritten;
  }

  for (const entry of expectedCurrentEntries) {
    expect(events.some((event) => event.currentEntry === entry)).toBe(true);
  }
}

async function waitForAbortStatus(id: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const status = await postJson<CancelStatusPayload>(`${baseUrl}/archives/node/zip/cancel-status?id=${id}`);

    if (status.started && status.files.find((file) => file.format === 'zip')?.exists === false) {
      return;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}
