import { describe, expect, it } from 'vitest';
import { createRequest } from './request';
import { generateRequestCode } from './request-code';

describe('generateRequestCode', () => {
  it('generates shell and JavaScript for a request with headers and a raw body', () => {
    const request = {
      ...createRequest(),
      method: 'POST',
      url: 'https://api.example.com/items',
      headers: [{ name: 'Content-Type', value: 'application/json' }],
      body: `{"name":"Ada's"}`
    };

    expect(generateRequestCode(request, 'curl')).toContain(String.raw`--data-raw '{"name":"Ada'\''s"}'`);
    expect(generateRequestCode(request, 'javascript')).toContain('await fetch(url, {');
    expect(generateRequestCode(request, 'javascript')).toContain(JSON.stringify(request.body));
  });

  it('generates multipart code without setting the boundary header manually', () => {
    const request = {
      ...createRequest(),
      method: 'POST',
      url: 'https://api.example.com/upload',
      bodyMode: 'form-data' as const,
      headers: [{ name: 'Content-Type', value: 'multipart/form-data' }],
      formFields: [
        { id: 'title', name: 'title', value: 'hello', type: 'text' as const },
        { id: 'photo', name: 'photo', value: '', type: 'file' as const, fileName: 'photo.png' },
      ],
    };

    const curl = generateRequestCode(request, 'curl');
    const javascript = generateRequestCode(request, 'javascript');
    expect(curl).toContain("--form 'photo=@photo.png'");
    expect(javascript).toContain('body.append("title", "hello");');
    expect(javascript).toContain('body.append("photo", file2, "photo.png");');
    expect(javascript).not.toContain('multipart/form-data');
  });

  it('generates URL-encoded and binary request bodies', () => {
    const urlencoded = {
      ...createRequest(),
      bodyMode: 'urlencoded' as const,
      formFields: [{ id: 'q', name: 'q', value: 'hello world', type: 'text' as const }],
    };
    expect(generateRequestCode(urlencoded, 'curl')).toContain("q=hello+world");
    expect(generateRequestCode(urlencoded, 'javascript')).toContain('body.append("q", "hello world");');

    const binary = { ...createRequest(), bodyMode: 'binary' as const, bodyFileName: 'payload.bin' };
    expect(generateRequestCode(binary, 'curl')).toContain("--data-binary '@payload.bin'");
    expect(generateRequestCode(binary, 'javascript')).toContain('#apivu-binary-file');
  });
});
