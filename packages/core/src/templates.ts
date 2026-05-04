import type { TemplateContext, TemplateVariables } from './types.js';

export class TemplateResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateResolutionError';
  }
}

export function createTemplateContext(customVariables: TemplateVariables = {}, now = new Date()): TemplateContext {
  const isoTimestamp = now.toISOString();

  return {
    builtInVariables: {
      date: isoTimestamp.slice(0, 10),
      timestamp: isoTimestamp.replace(/[:.]/g, '-'),
      unix: Math.floor(now.getTime() / 1000)
    },
    customVariables
  };
}

export function resolveTemplate(template: string, context: TemplateContext): string {
  const variables = {
    ...context.builtInVariables,
    ...context.customVariables
  };

  return template.replace(/\{([A-Za-z0-9_.-]+)\}/g, (match, key: string) => {
    const value = variables[key];

    if (value === undefined) {
      throw new TemplateResolutionError(`Unknown template variable: ${key}`);
    }

    return formatTemplateValue(value);
  });
}

function formatTemplateValue(value: string | number | boolean | Date): string {
  if (value instanceof Date) {
    return value.toISOString();
  }

  return String(value);
}
