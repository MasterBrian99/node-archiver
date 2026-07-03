import { DynamicModule, Module, type Provider } from '@nestjs/common';
import { ArchiverService } from './archiver.service.js';
import {
  ARCHIVER_BACKEND,
  ARCHIVER_MODULE_OPTIONS,
  type ArchiverModuleAsyncOptions,
  type ArchiverModuleOptions,
  type ArchiverOptionsFactory
} from './provider.js';

@Module({})
export class ArchiverModule {
  static forRoot(options: ArchiverModuleOptions): DynamicModule {
    const backend = resolveBackend(options);

    return {
      exports: [ARCHIVER_BACKEND, ArchiverService],
      module: ArchiverModule,
      providers: [
        {
          provide: ARCHIVER_MODULE_OPTIONS,
          useValue: options
        },
        {
          provide: ARCHIVER_BACKEND,
          useValue: backend
        },
        ArchiverService
      ]
    };
  }

  static forRootAsync(options: ArchiverModuleAsyncOptions): DynamicModule {
    const optionsProvider = createAsyncOptionsProvider(options);
    const backendProvider: Provider = {
      inject: [ARCHIVER_MODULE_OPTIONS],
      provide: ARCHIVER_BACKEND,
      useFactory: (moduleOptions: ArchiverModuleOptions) => resolveBackend(moduleOptions)
    };

    return {
      exports: [ARCHIVER_BACKEND, ArchiverService],
      imports: [...(options.imports ?? [])],
      module: ArchiverModule,
      providers: [
        optionsProvider,
        backendProvider,
        ...(options.extraProviders ?? []),
        ArchiverService
      ]
    };
  }

  static register(options: ArchiverModuleOptions): DynamicModule {
    return ArchiverModule.forRoot(options);
  }
}

function createAsyncOptionsProvider(options: ArchiverModuleAsyncOptions): Provider {
  if (options.useFactory !== undefined) {
    return {
      inject: [...(options.inject ?? [])],
      provide: ARCHIVER_MODULE_OPTIONS,
      useFactory: options.useFactory
    };
  }

  if (options.useExisting !== undefined) {
    return {
      inject: [options.useExisting],
      provide: ARCHIVER_MODULE_OPTIONS,
      useFactory: (factory: ArchiverOptionsFactory) => factory.createArchiverOptions()
    };
  }

  throw new Error('ArchiverModule.forRootAsync() requires either useFactory or useExisting.');
}

function resolveBackend(options: ArchiverModuleOptions): ArchiverModuleOptions['backend'] {
  if (options.backend === undefined || options.backend === null) {
    throw new Error('ArchiverModule requires a backend.');
  }

  return options.backend;
}
