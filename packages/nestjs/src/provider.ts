import type { InjectionToken, ModuleMetadata, OptionalFactoryDependency, Provider, Type } from '@nestjs/common';
import type { ArchiveBackend } from '@abcd/archiver-core';

export const ARCHIVER_BACKEND = Symbol('ARCHIVER_BACKEND');
export const ARCHIVER_MODULE_OPTIONS = Symbol('ARCHIVER_MODULE_OPTIONS');
export const ARCHIVER_NODE = Symbol('ARCHIVER_NODE');
export const ARCHIVER_RUST = Symbol('ARCHIVER_RUST');

export type ArchiverBackendProvider = ArchiveBackend;

export type MaybePromise<T> = T | Promise<T>;

export interface ArchiverOptionsFactory {
  createArchiverOptions(): MaybePromise<ArchiverModuleOptions>;
}

export interface ArchiverModuleOptions {
  readonly backend: ArchiveBackend;
}

export interface ArchiverModuleAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  readonly inject?: readonly (InjectionToken | OptionalFactoryDependency)[] | undefined;
  readonly extraProviders?: readonly Provider[] | undefined;
  readonly useExisting?: Type<ArchiverOptionsFactory> | undefined;
  readonly useFactory?: (...args: any[]) => MaybePromise<ArchiverModuleOptions>;
}
