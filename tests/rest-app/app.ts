import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type {
  ArchiveBuilder,
  ArchiveFormat,
  BackendCapabilities
} from '@abcd/archiver-core';
import { createArchiver as createNodeArchiver, nodeBackendCapabilities } from '@abcd/archiver-node';
import { createArchiver as createRustArchiver, rustBackendCapabilities } from '@abcd/archiver-rs';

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
