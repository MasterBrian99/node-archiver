import { DynamicModule, Module } from '@nestjs/common';
import { ARCHIVER_BACKEND, ARCHIVER_MODULE_OPTIONS, type ArchiverModuleOptions } from './provider.js';

@Module({})
export class ArchiverModule {
  static forRoot(options: ArchiverModuleOptions): DynamicModule {
    const backend = resolveBackend(options);

    return {
      exports: [ARCHIVER_BACKEND],
      module: ArchiverModule,
      providers: [
        {
          provide: ARCHIVER_MODULE_OPTIONS,
          useValue: options
        },
        {
          provide: ARCHIVER_BACKEND,
          useValue: backend
        }
      ]
    };
  }
}

function resolveBackend(options: ArchiverModuleOptions): ArchiverModuleOptions['backend'] {
  if (options.backend === undefined || options.backend === null) {
    throw new Error('ArchiverModule requires a backend.');
  }

  return options.backend;
}
