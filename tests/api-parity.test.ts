import { describe, expectTypeOf, it } from 'vitest';
import { createArchiver as createNodeArchiver } from '@abcd/archiver-node';
import { createArchiver as createRustArchiver } from '@abcd/archiver-rs';

describe('backend API parity', () => {
  it('keeps Node and Rust createArchiver exports type-compatible', () => {
    expectTypeOf(createRustArchiver).toEqualTypeOf(createNodeArchiver);
    expectTypeOf(createRustArchiver()).toEqualTypeOf(createNodeArchiver());
  });
});
