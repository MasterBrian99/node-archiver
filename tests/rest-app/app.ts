import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type {
  ArchiveBuilder,
  ArchiveFormat,
  ArchivePlan,
  ArchiveProgressEvent,
  BackendCapabilities
} from '@abcd/archiver-core';
import { createArchiver as createNodeArchiver, nodeBackendCapabilities } from '@abcd/archiver-node';
import { createArchiver as createRustArchiver, rustBackendCapabilities } from '@abcd/archiver-rs';
import { inspectArchive } from './archive-inspection.js';

const FORMATS = ['zip', 'tar', 'tar.gz'] as const satisfies readonly ArchiveFormat[];

interface BackendRegistration {
  readonly capabilities: BackendCapabilities;
  readonly createArchiver: () => ArchiveBuilder;
}

const BACKENDS: Readonly<Record<string, BackendRegistration>> = {
  node: {
    capabilities: nodeBackendCapabilities,
    createArchiver: createNodeArchiver
  },
  rust: {
    capabilities: rustBackendCapabilities,
    createArchiver: createRustArchiver
  }
};

export interface RestArchiverApp {
  readonly server: Server;
  readonly rootDirectory: string;
  readonly outputDirectory: string;
  cleanup: () => Promise<void>;
}

interface FixturePaths {
  readonly rootDirectory: string;
  readonly fixtureDirectory: string;
  readonly outputDirectory: string;
  readonly sourceFile: string;
  readonly sourceDirectory: string;
  readonly nonFileSource: string;
  readonly largeDirectory: string;
}

export async function createRestArchiverApp(rootDirectory: string): Promise<RestArchiverApp> {
  const fixtures = await createFixtures(rootDirectory);
  const server = createServer((request, response) => {
    void handleRequest(fixtures, request, response);
  });

  return {
    cleanup: async () => {
      await rm(rootDirectory, { force: true, recursive: true });
    },
    outputDirectory: fixtures.outputDirectory,
    rootDirectory,
    server
  };
}

async function createFixtures(rootDirectory: string): Promise<FixturePaths> {
  const fixtureDirectory = join(rootDirectory, 'fixtures');
  const outputDirectory = join(rootDirectory, 'output');
  const sourceDirectory = join(fixtureDirectory, 'directory-source');
  const nestedDirectory = join(sourceDirectory, 'nested');
  const nonFileSource = join(fixtureDirectory, 'not-a-file');
  const largeDirectory = join(fixtureDirectory, 'large-directory');

  await mkdir(nestedDirectory, { recursive: true });
  await mkdir(nonFileSource, { recursive: true });
  await mkdir(largeDirectory, { recursive: true });
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(join(fixtureDirectory, 'source-file.txt'), 'file source');
  await writeFile(join(sourceDirectory, 'root.txt'), 'directory root');
  await writeFile(join(nestedDirectory, 'child.txt'), 'directory child');
  await writeFile(join(largeDirectory, 'a.bin'), Buffer.alloc(256 * 1024, 1));
  await writeFile(join(largeDirectory, 'b.bin'), Buffer.alloc(256 * 1024, 2));

  return {
    fixtureDirectory,
    largeDirectory,
    nonFileSource,
    outputDirectory,
    rootDirectory,
    sourceDirectory,
    sourceFile: join(fixtureDirectory, 'source-file.txt')
  };
}

async function handleRequest(fixtures: FixturePaths, request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const route = parseRoute(url.pathname);

    if (route === undefined) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }

    const backend = BACKENDS[route.backendName];

    if (backend === undefined) {
      sendJson(response, 404, { error: `Unknown backend: ${route.backendName}` });
      return;
    }

    if (!isArchiveFormat(route.format) || !backend.capabilities.formats.includes(route.format)) {
      sendJson(response, 400, { error: `Unsupported archive format: ${route.format}` });
      return;
    }

    if (route.action === 'filesystem') {
      await handleFilesystem(fixtures, backend, route.format, url, response);
      return;
    }

    if (route.action === 'stream') {
      await handleStream(fixtures, backend, route.format, response);
      return;
    }

    if (route.action === 'preview') {
      await handlePreview(fixtures, backend, route.format, url, response);
      return;
    }

    if (route.action === 'progress') {
      await handleProgress(fixtures, backend, route.format, response);
      return;
    }

    if (route.action === 'cancel') {
      await handleClientCancellation(fixtures, backend, route.format, url, request, response);
      return;
    }

    if (route.action === 'cancel-status') {
      await handleCancellationStatus(fixtures, url, response);
      return;
    }

    sendJson(response, 404, { error: 'Not found' });
  } catch (error) {
    sendJson(response, 500, errorPayload(error));
  }
}

interface ParsedRoute {
  readonly backendName: string;
  readonly format: string;
  readonly action: string;
}

function parseRoute(pathname: string): ParsedRoute | undefined {
  const match = /^\/archives\/([^/]+)\/(.+)\/([^/]+)$/.exec(pathname);

  if (match === null) {
    return undefined;
  }

  return {
    action: match[3] ?? '',
    backendName: match[1] ?? '',
    format: match[2] ?? ''
  };
}

function isArchiveFormat(format: string): format is ArchiveFormat {
  return FORMATS.includes(format as ArchiveFormat);
}

async function handleFilesystem(
  fixtures: FixturePaths,
  backend: BackendRegistration,
  format: ArchiveFormat,
  url: URL,
  response: ServerResponse
): Promise<void> {
  const checksum = url.searchParams.get('checksum') === 'sha512' ? 'sha512' : 'sha256';
  const includeFileChecksums = url.searchParams.get('entryChecksums') !== 'false';
  const scenario = url.searchParams.get('scenario') ?? 'valid';
  const outputPath = join(fixtures.outputDirectory, scenario === 'no-overwrite' ? `existing.${format}` : `archive-${randomUUID()}.${format}`);
  const progress: ArchiveProgressEvent[] = [];

  if (scenario === 'no-overwrite') {
    await writeFile(outputPath, 'existing archive');
  }

  let result;

  try {
    result = await createScenarioBuilder(backend, fixtures, format)
      .manifest({ includeFileChecksums, path: 'meta/manifest.json' })
      .checksum(checksum)
      .output(outputPath, {
        onProgress: (event) => progress.push(event)
      });
  } catch (error) {
    if (scenario === 'no-overwrite') {
      sendJson(response, 422, {
        error: errorPayload(error),
        preservedContent: await readFile(outputPath, 'utf8')
      });
      return;
    }

    throw error;
  }

  const archive = await readFile(outputPath);
  const inspection = inspectArchive(archive, format, ['meta/manifest.json']);
  const manifestText = inspection.textEntries['meta/manifest.json'];

  sendJson(response, 200, {
    archive: {
      entryNames: inspection.entryNames,
      metadata: inspection.entries,
      sha256: createHash('sha256').update(archive).digest('hex'),
      sha512: createHash('sha512').update(archive).digest('hex')
    },
    manifest: manifestText === undefined ? undefined : JSON.parse(manifestText),
    outputExists: await exists(outputPath),
    progress,
    result
  });
}

function createScenarioBuilder(backend: BackendRegistration, fixtures: FixturePaths, format: ArchiveFormat): ArchiveBuilder {
  return backend
    .createArchiver()
    .format(format)
    .addText('text source', { name: 'text.txt' })
    .addBuffer(Buffer.from('buffer source'), { name: 'buffer.bin' })
    .addFile(fixtures.sourceFile, { name: 'file.txt' })
    .addDirectory(fixtures.sourceDirectory, { name: 'dir', prefix: 'bundle' })
    .deterministic();
}

async function handleStream(
  fixtures: FixturePaths,
  backend: BackendRegistration,
  format: ArchiveFormat,
  response: ServerResponse
): Promise<void> {
  const stream = await createScenarioBuilder(backend, fixtures, format).stream();

  response.writeHead(200, {
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="archive.${format}"`,
    'Content-Type': 'application/octet-stream',
    'X-Archive-Format': format
  });

  await pipeline(stream, response);
}

async function handlePreview(
  fixtures: FixturePaths,
  backend: BackendRegistration,
  format: ArchiveFormat,
  url: URL,
  response: ServerResponse
): Promise<void> {
  const outputPath = join(fixtures.outputDirectory, `preview-{version}.${format}`);

  try {
    const plan = await createPreviewBuilder(fixtures, backend, format, url.searchParams.get('scenario') ?? 'valid')
      .preview(outputPath, { variables: { version: '1.0.0' } });

    sendJson(response, 200, {
      outputExists: await exists(plan.outputPath ?? ''),
      plan: serializePlan(plan)
    });
  } catch (error) {
    sendJson(response, 422, errorPayload(error));
  }
}

function createPreviewBuilder(
  fixtures: FixturePaths,
  backend: BackendRegistration,
  format: ArchiveFormat,
  scenario: string
): ArchiveBuilder {
  const builder = backend.createArchiver().format(format);

  if (scenario === 'duplicate') {
    return builder.addText('one', { name: 'same.txt' }).addText('two', { name: 'same.txt' });
  }

  if (scenario === 'missing-source') {
    return builder.addFile(join(fixtures.fixtureDirectory, 'missing.txt'), { name: 'missing.txt' });
  }

  if (scenario === 'non-file-source') {
    return builder.addFile(fixtures.nonFileSource, { name: 'not-a-file' });
  }

  if (scenario === 'unsafe-path') {
    return builder.addText('unsafe', { name: '../unsafe.txt' });
  }

  if (scenario === 'invalid-template') {
    return builder.addText('template', { name: 'template.txt' }).manifest({ path: 'meta/{missing}/manifest.json' });
  }

  return builder
    .addText('preview text', { name: 'text.txt' })
    .addFile(fixtures.sourceFile, { name: 'file.txt' })
    .addDirectory(fixtures.sourceDirectory, { name: 'dir', prefix: 'bundle' })
    .manifest({ path: 'meta/{version}/manifest.json' })
    .deterministic();
}

function serializePlan(plan: ArchivePlan): unknown {
  return {
    ...plan,
    entries: plan.entries.map((entry) => ({
      ...entry,
      modifiedAt: entry.modifiedAt?.toISOString(),
      sourceData: entry.sourceData === undefined ? undefined : { byteLength: entry.sourceData.byteLength }
    }))
  };
}

async function handleProgress(
  fixtures: FixturePaths,
  backend: BackendRegistration,
  format: ArchiveFormat,
  response: ServerResponse
): Promise<void> {
  const outputPath = join(fixtures.outputDirectory, `progress-${randomUUID()}.${format}`);
  const progress: ArchiveProgressEvent[] = [];
  const result = await backend
    .createArchiver()
    .format(format)
    .addDirectory(fixtures.largeDirectory, { name: 'large' })
    .output(outputPath, { onProgress: (event) => progress.push(event) });

  sendJson(response, 200, {
    progress,
    result
  });
}

async function handleClientCancellation(
  fixtures: FixturePaths,
  backend: BackendRegistration,
  format: ArchiveFormat,
  url: URL,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  if (!backend.capabilities.supportsCancellation) {
    sendJson(response, 501, {
      capabilities: backend.capabilities,
      skipped: true
    });
    return;
  }

  const id = url.searchParams.get('id') ?? randomUUID();
  const outputPath = join(fixtures.outputDirectory, `cancel-${id}.${format}`);
  const markerPath = join(fixtures.outputDirectory, `cancel-${id}.started`);
  const controller = new AbortController();

  await writeFile(markerPath, 'started');

  request.once('close', () => {
    controller.abort(new Error('HTTP client disconnected'));
  });

  await delay(75);

  try {
    await backend
      .createArchiver()
      .format(format)
      .addDirectory(fixtures.largeDirectory, { name: 'large' })
      .output(outputPath, { signal: controller.signal });

    sendJson(response, 200, {
      aborted: false,
      outputExists: await exists(outputPath)
    });
  } catch (error) {
    if (!response.headersSent) {
      sendJson(response, 499, {
        aborted: true,
        error: errorPayload(error),
        outputExists: await exists(outputPath)
      });
    }
  }
}

async function handleCancellationStatus(fixtures: FixturePaths, url: URL, response: ServerResponse): Promise<void> {
  const id = url.searchParams.get('id');

  if (id === null) {
    sendJson(response, 400, { error: 'Missing id' });
    return;
  }

  const matches = await Promise.all(FORMATS.map(async (format) => ({
    exists: await exists(join(fixtures.outputDirectory, `cancel-${id}.${format}`)),
    format
  })));

  sendJson(response, 200, {
    files: matches,
    started: await exists(join(fixtures.outputDirectory, `cancel-${id}.started`))
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(payload));
}

function errorPayload(error: unknown): { readonly error: string; readonly name: string } {
  if (error instanceof Error) {
    return {
      error: error.message,
      name: error.name
    };
  }

  return {
    error: String(error),
    name: 'Error'
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
