import 'reflect-metadata';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ArchivePlan, ArchiveResult } from '@abcd/archiver-core';
import { describe, expect, it } from 'vitest';
import type { ArchiveBackend } from '../test-support.js';
import { ArchiverModule } from '../archiver.module.js';
import { ArchiverService } from '../archiver.service.js';
import {
  ARCHIVER_BACKEND,
  ARCHIVER_NODE,
  ARCHIVER_RUST,
  type ArchiverModuleOptions,
  type ArchiverOptionsFactory
} from '../provider.js';

describe('ArchiverService', () => {
  it('creates core builders that delegate execution to the configured backend', async () => {
    let receivedPlan: ArchivePlan | undefined;
    const backend = createMockBackend(async (plan) => {
      receivedPlan = plan;

      return createResult(plan);
    });
    const service = new ArchiverService(backend);

    const result = await service.create().format('zip').addText('hello', { name: 'hello.txt' }).output('archive.zip');

    expect(service.capabilities).toBe(backend.capabilities);
    expect(receivedPlan?.format).toBe('zip');
    expect(receivedPlan?.entries.map((entry) => entry.archivePath)).toEqual(['hello.txt']);
    expect(result.outputPath).toBe('archive.zip');
  });

  it('registers the service and backend with forRoot()', async () => {
    const backend = createMockBackend();

    @Module({
      imports: [ArchiverModule.forRoot({ backend })]
    })
    class TestModule {}

    const app = await NestFactory.createApplicationContext(TestModule, { logger: false });

    try {
      expect(app.get(ARCHIVER_BACKEND)).toBe(backend);
      expect(app.get(ArchiverService).capabilities.backend).toBe('mock');
    } finally {
      await app.close();
    }
  });

  it('keeps register() as a compatibility alias for forRoot()', async () => {
    const backend = createMockBackend();

    @Module({
      imports: [ArchiverModule.register({ backend })]
    })
    class TestModule {}

    const app = await NestFactory.createApplicationContext(TestModule, { logger: false });

    try {
      expect(app.get(ArchiverService).capabilities).toBe(backend.capabilities);
    } finally {
      await app.close();
    }
  });

  it('supports async module options with useFactory()', async () => {
    const backend = createMockBackend();

    @Module({
      imports: [
        ArchiverModule.forRootAsync({
          useFactory: async () => ({ backend })
        })
      ]
    })
    class TestModule {}

    const app = await NestFactory.createApplicationContext(TestModule, { logger: false });

    try {
      expect(app.get(ARCHIVER_BACKEND)).toBe(backend);
    } finally {
      await app.close();
    }
  });

  it('supports async module options with useExisting()', async () => {
    const backend = createMockBackend();

    class ExistingOptionsFactory implements ArchiverOptionsFactory {
      createArchiverOptions(): ArchiverModuleOptions {
        return { backend };
      }
    }

    @Module({
      exports: [ExistingOptionsFactory],
      providers: [ExistingOptionsFactory]
    })
    class ExistingOptionsModule {}

    @Module({
      imports: [
        ExistingOptionsModule,
        ArchiverModule.forRootAsync({
          imports: [ExistingOptionsModule],
          useExisting: ExistingOptionsFactory
        })
      ]
    })
    class TestModule {}

    const app = await NestFactory.createApplicationContext(TestModule, { logger: false });

    try {
      expect(app.get(ArchiverService).capabilities).toBe(backend.capabilities);
    } finally {
      await app.close();
    }
  });

  it('exports backend-selection tokens without binding to backend packages', () => {
    expect(ARCHIVER_NODE).toBeTypeOf('symbol');
    expect(ARCHIVER_RUST).toBeTypeOf('symbol');
  });
});

function createMockBackend(execute: (plan: ArchivePlan) => Promise<ArchiveResult> = async (plan) => createResult(plan)): ArchiveBackend {
  return {
    capabilities: {
      backend: 'mock',
      formats: ['zip'],
      supportsCancellation: false,
      supportsChecksum: [],
      supportsDeterministic: true,
      supportsManifest: true,
      supportsPreview: true,
      supportsProgress: false,
      supportsStreaming: false
    },
    execute,
    stream: async () => {
      throw new Error('not used');
    }
  };
}

function createResult(plan: ArchivePlan): ArchiveResult {
  return {
    bytesRead: 0,
    bytesWritten: 0,
    durationMs: 0,
    entries: plan.entries.length,
    format: plan.format,
    outputPath: plan.outputPath
  };
}
