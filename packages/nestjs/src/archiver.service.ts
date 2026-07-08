import { Inject, Injectable } from '@nestjs/common';
import { CoreArchiveBuilder, type ArchiveBuilder, type BackendCapabilities } from '@abcd/archiver-core';
import { ARCHIVER_BACKEND, type ArchiverBackendProvider } from './provider.js';

@Injectable()
export class ArchiverService {
  constructor(@Inject(ARCHIVER_BACKEND) private readonly backend: ArchiverBackendProvider) {}

  get capabilities(): BackendCapabilities {
    return this.backend.capabilities;
  }

  create(): ArchiveBuilder {
    return new CoreArchiveBuilder(this.backend);
  }
}
