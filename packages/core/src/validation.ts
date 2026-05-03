export function normalizeArchivePath(input: string): string {
  const normalized = input.replace(/\\/g, '/').replace(/\/+/g, '/').trim();

  if (normalized.length === 0) {
    throw new Error('Archive entry path must not be empty.');
  }

  return normalized;
}
