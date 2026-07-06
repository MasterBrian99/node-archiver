import { defineArchiveApiConformance } from '@abcd/archiver-core/conformance';
import { createNodeBackend } from '@abcd/archiver-node';
import { ArchiverService } from '@abcd/archiver-nestjs';

const service = new ArchiverService(createNodeBackend());

defineArchiveApiConformance({
  createArchiver: () => service.create(),
  name: 'NestJS-wrapped Node backend',
  writableFormats: ['tar', 'tar.gz', 'zip']
});
