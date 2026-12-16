import type { FormField } from './request';

export type ParsedMultipartField = {
  field: FormField;
  content: string;
  contentType: string;
};

function parameter(value: string, key: string): string {
  const match = new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*(?:"((?:\\\\.|[^"])*)"|([^;\\s]*))`, 'i').exec(value);
  return (match?.[1] ?? match?.[2] ?? '').replace(/\\(.)/g, '$1');
}

function findBoundary(body: string, contentType: string): string | null {
  const declared = parameter(contentType, 'boundary');
  if (declared) return declared;
  const firstLine = body.split(/\r?\n/, 1)[0] ?? '';
  if (!firstLine.startsWith('--') || firstLine.endsWith('--')) return null;
  return firstLine.slice(2);
}

export function parseMultipartBody(body: string, contentType = ''): ParsedMultipartField[] | null {
  const boundary = findBoundary(body, contentType);
  if (!boundary) return null;
  const delimiter = `--${boundary}`;
  if (!body.startsWith(delimiter)) return null;

  const result: ParsedMultipartField[] = [];
  for (const rawPart of body.slice(delimiter.length).split(delimiter)) {
    let part = rawPart.replace(/^\r?\n/, '');
    if (!part || part.startsWith('--')) continue;
    part = part.replace(/\r?\n$/, '');
    const headerSeparator = part.indexOf('\r\n\r\n');
    const separatorLength = 4;
    const alternateSeparator = part.indexOf('\n\n');
    const splitAt = headerSeparator >= 0 ? headerSeparator : alternateSeparator;
    if (splitAt < 0) continue;
    const headersText = part.slice(0, splitAt);
    const content = part.slice(splitAt + (headerSeparator >= 0 ? separatorLength : 2));
    const disposition = headersText.split(/\r?\n/).find((line) => /^content-disposition\s*:/i.test(line));
    if (!disposition) continue;
    const name = parameter(disposition.slice(disposition.indexOf(':') + 1), 'name');
    if (!name) continue;
    const fileName = parameter(disposition.slice(disposition.indexOf(':') + 1), 'filename');
    const contentTypeHeader = headersText.split(/\r?\n/).find((line) => /^content-type\s*:/i.test(line));
    result.push({
      field: {
        id: crypto.randomUUID(),
        name,
        value: fileName ? '' : content,
        type: fileName ? 'file' : 'text',
        ...(fileName ? { fileName } : {}),
      },
      content,
      contentType: contentTypeHeader?.slice(contentTypeHeader.indexOf(':') + 1).trim() ?? '',
    });
  }
  return result.length ? result : null;
}
