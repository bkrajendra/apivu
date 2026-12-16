import { describe, expect, it } from 'vitest';
import { parseMultipartBody } from './parse-multipart';

describe('parseMultipartBody', () => {
  it('reads text fields from browser-style multipart bodies', () => {
    const body = [
      '------WebKitFormBoundary123',
      'Content-Disposition: form-data; name="request"',
      '',
      '{"type":"EntityUpdates","requests":[{"operation":"CREATE"}]}',
      '------WebKitFormBoundary123--',
      '',
    ].join('\r\n');

    expect(parseMultipartBody(body, 'multipart/form-data; boundary=----WebKitFormBoundary123')).toMatchObject([
      { field: { name: 'request', type: 'text', value: '{"type":"EntityUpdates","requests":[{"operation":"CREATE"}]}' } },
    ]);
  });

  it('infers a boundary and exposes file content for the caller to keep in memory', () => {
    const body = [
      '--upload-boundary',
      'Content-Disposition: form-data; name="attachment"; filename="report.txt"',
      'Content-Type: text/plain',
      '',
      'file contents',
      '--upload-boundary--',
    ].join('\n');

    expect(parseMultipartBody(body)).toMatchObject([
      {
        field: { name: 'attachment', type: 'file', fileName: 'report.txt', value: '' },
        content: 'file contents',
        contentType: 'text/plain',
      },
    ]);
  });

  it('returns null when the multipart body cannot be parsed', () => {
    expect(parseMultipartBody('not multipart')).toBeNull();
    expect(parseMultipartBody('--wrong\r\nContent-Disposition: form-data; name="x"\r\n\r\nx', 'multipart/form-data; boundary=expected')).toBeNull();
  });
});
