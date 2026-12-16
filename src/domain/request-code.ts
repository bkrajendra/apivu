import { buildGraphqlPayload } from './graphql';
import type { ApiRequest, FormField, HeaderPair } from './request';

export type CodeLanguage = 'curl' | 'javascript';

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function json(value: string): string {
  return JSON.stringify(value);
}

function effectiveHeaders(request: ApiRequest): HeaderPair[] {
  const headers = request.headers.filter((header) => {
    const name = header.name.toLowerCase();
    if (request.auth.type !== 'none' && name === 'authorization') return false;
    if (request.cookies.length && name === 'cookie') return false;
    return !(request.bodyMode === 'form-data' && name === 'content-type');
  });
  if (request.auth.type === 'bearer' && request.auth.token) {
    headers.push({ name: 'Authorization', value: `Bearer ${request.auth.token}` });
  } else if (request.auth.type === 'basic' && (request.auth.username || request.auth.password)) {
    const bytes = new TextEncoder().encode(`${request.auth.username}:${request.auth.password}`);
    const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
    const encoded = btoa(binary);
    headers.push({ name: 'Authorization', value: `Basic ${encoded}` });
  }
  const cookies = request.cookies.filter(({ name }) => name).map(({ name, value }) => `${name}=${value}`);
  if (cookies.length) headers.push({ name: 'Cookie', value: cookies.join('; ') });
  return headers;
}

function getBody(request: ApiRequest): string {
  if (request.bodyMode === 'graphql') {
    const result = buildGraphqlPayload(request.graphql);
    if ('error' in result) throw new Error(result.error);
    return result.body;
  }
  if (request.bodyMode === 'urlencoded' && request.formFields) {
    const body = new URLSearchParams();
    request.formFields.forEach(({ name, value }) => body.append(name, value));
    return body.toString();
  }
  return request.body;
}

function formFields(request: ApiRequest): FormField[] {
  return request.formFields ?? [];
}

export function generateRequestCode(request: ApiRequest, language: CodeLanguage): string {
  return language === 'curl' ? generateCurl(request) : generateJavaScript(request);
}

function generateCurl(request: ApiRequest): string {
  const lines = [`curl --request ${shellQuote(request.method)} --url ${shellQuote(request.url)}`];
  for (const header of effectiveHeaders(request)) {
    if (header.name.trim()) lines.push(`  --header ${shellQuote(`${header.name}: ${header.value}`)}`);
  }
  if (request.bodyMode === 'form-data') {
    for (const field of formFields(request)) {
      const value = field.type === 'file' ? `@${field.fileName ?? 'path/to/file'}` : field.value;
      lines.push(`  --form ${shellQuote(`${field.name}=${value}`)}`);
    }
  } else if (request.bodyMode === 'binary') {
    lines.push(`  --data-binary ${shellQuote(`@${request.bodyFileName ?? 'path/to/file'}`)}`);
  } else {
    const body = getBody(request);
    if (body) lines.push(`  --data-raw ${shellQuote(body)}`);
  }
  return lines.join(' \\\n');
}

function generateJavaScript(request: ApiRequest): string {
  const headers = effectiveHeaders(request);
  const lines = [
    `const url = ${json(request.url)};`,
    `const headers = new Headers(${JSON.stringify(Object.fromEntries(headers.map(({ name, value }) => [name, value])))});`,
  ];
  let body: string | null = null;
  if (request.bodyMode === 'form-data') {
    lines.push('const body = new FormData();');
    formFields(request).forEach((field, index) => {
      if (field.type === 'file') {
        const variable = `file${index + 1}`;
        lines.push(`const ${variable} = document.querySelector(${json(`#apivu-file-${index + 1}`)})?.files?.[0];`);
        lines.push(`if (!${variable}) throw new Error(${json(`Select a file for "${field.name}" first.`)});`);
        lines.push(`body.append(${json(field.name)}, ${variable}, ${json(field.fileName ?? '')});`);
      } else {
        lines.push(`body.append(${json(field.name)}, ${json(field.value)});`);
      }
    });
    body = 'body';
  } else if (request.bodyMode === 'binary') {
    lines.push(`const body = document.querySelector("#apivu-binary-file")?.files?.[0];`);
    lines.push('if (!body) throw new Error("Select the binary file first.");');
    body = 'body';
  } else if (request.bodyMode === 'urlencoded' && request.formFields) {
    lines.push('const body = new URLSearchParams();');
    formFields(request).forEach(({ name, value }) => lines.push(`body.append(${json(name)}, ${json(value)});`));
    body = 'body';
  } else {
    const text = getBody(request);
    if (text) body = json(text);
  }
  lines.push(
    `const response = await fetch(url, {`,
    `  method: ${json(request.method)},`,
    `  headers,`,
    ...(body ? [`  body: ${body},`] : []),
    `});`,
    `console.log(response.status, await response.text());`,
  );
  return lines.join('\n');
}

export function displayRequestBody(request: ApiRequest): string {
  if (request.bodyMode === 'form-data') {
    return formFields(request)
      .map(({ name, value, type, fileName }) => `${name}=${type === 'file' ? `@${fileName ?? 'Choose file'}` : value}`)
      .join('\n');
  }
  if (request.bodyMode === 'urlencoded' && request.formFields) return getBody(request);
  if (request.bodyMode === 'binary') return request.bodyFileName ? `[Binary file: ${request.bodyFileName}]` : '';
  return getBody(request);
}
