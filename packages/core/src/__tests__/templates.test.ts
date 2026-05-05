import { describe, expect, it } from 'vitest';
import { createTemplateContext, resolveTemplate, TemplateResolutionError } from '../templates.js';

describe('resolveTemplate', () => {
  it('resolves built-in and custom variables', () => {
    const context = createTemplateContext({ version: '1.2.3' }, new Date('2026-05-15T10:00:00.000Z'));
    expect(resolveTemplate('release-{version}-{date}.zip', context)).toBe('release-1.2.3-2026-05-15.zip');
  });

  it('rejects unknown variables', () => {
    const context = createTemplateContext();
    expect(() => resolveTemplate('archive-{missing}.zip', context)).toThrow(TemplateResolutionError);
  });
});
