import type { TemplateContext, TemplateVariables } from './types.js';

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
