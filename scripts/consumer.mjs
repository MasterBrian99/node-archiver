import { createTemplateContext, normalizeArchivePath, resolveTemplate } from '@abcd/archiver-core';

const normalized = normalizeArchivePath('folder\\file.txt');
const context = createTemplateContext({ version: '1.0.0' }, new Date('2026-08-20T00:00:00.000Z'));
const name = resolveTemplate('release-{version}-{date}.zip', context);

if (normalized !== 'folder/file.txt') {
  throw new Error(`unexpected normalized path: ${normalized}`);
}

if (name !== 'release-1.0.0-2026-08-20.zip') {
  throw new Error(`unexpected resolved template: ${name}`);
}

console.log('consumer smoke passed');
