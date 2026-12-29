import { parse as parseYaml } from 'yaml';
import type { EnvVariable } from './environment';
import { createRequest, type ApiRequest, type FormField, type SavedCollection } from './request';

export type OpenApiImport = { collection: SavedCollection; skipped: string[]; variables: EnvVariable[] };

type Obj = Record<string, unknown>;

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];
const FORM = 'application/x-www-form-urlencoded';
const MULTIPART = 'multipart/form-data';
const MAX_DEPTH = 10;
const MAX_NODES = 2_000;

const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const obj = (value: unknown): Obj => (isObj(value) ? value : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const isJson = (type: string): boolean => /[/+]json$/.test(type);
const toText = (value: unknown): string => (value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));

/** Reads an import file as JSON, falling back to YAML. */
export function parseImportText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    try {
      return parseYaml(text, { merge: true, logLevel: 'error' });
    } catch {
      throw new Error('Could not read this file as JSON or YAML.');
    }
  }
}

export function isOpenApi(input: unknown): boolean {
  return isObj(input) && ['openapi', 'swagger'].some((key) => ['string', 'number'].includes(typeof input[key]));
}

function resolver(root: Obj, skip: (note: string) => void) {
  return function resolve(value: unknown): Obj {
    let current = obj(value);
    const seen = new Set<string>();
    while (typeof current.$ref === 'string') {
      const ref = current.$ref;
      let target: unknown;
      if (ref.startsWith('#/') && !seen.has(ref)) {
        target = root;
        for (const part of ref.slice(2).split('/')) {
          let key = part;
          try { key = decodeURIComponent(part); } catch { /* keep the raw segment */ }
          key = key.replace(/~1/g, '/').replace(/~0/g, '~');
          target = typeof target === 'object' && target !== null && Object.hasOwn(target, key) ? (target as Obj)[key] : undefined;
        }
      }
      seen.add(ref);
      if (!isObj(target)) {
        skip(`unresolved reference ${ref}`);
        return {};
      }
      // OpenAPI 3.1 allows keywords beside $ref; they refine the target.
      const { $ref: _ref, ...siblings } = current;
      current = { ...target, ...siblings };
    }
    return current;
  };
}

type Resolve = ReturnType<typeof resolver>;

/** The value a schema states outright, if any. */
function statedValue(schema: Obj): unknown {
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  return list(schema.enum)[0];
}

function mediaExample(media: Obj, resolve: Resolve): unknown {
  if (media.example !== undefined) return media.example;
  return isObj(media.examples) ? resolve(Object.values(media.examples)[0]).value : undefined;
}

const STRING_FORMATS: Record<string, string> = {
  date: '2026-01-01',
  'date-time': '2026-01-01T00:00:00Z',
  email: 'user@example.com',
  uuid: '00000000-0000-4000-8000-000000000000',
  uri: 'https://example.com',
  url: 'https://example.com',
};

function sampleSchema(input: unknown, resolve: Resolve): unknown {
  let nodes = 0;
  const active = new Set<string>();

  const visit = (value: unknown, depth: number): unknown => {
    const ref = isObj(value) ? str(value.$ref) : '';
    if (depth > MAX_DEPTH || ++nodes > MAX_NODES || (ref && active.has(ref))) return undefined;
    if (ref) active.add(ref);
    try {
      const schema = resolve(value);
      const stated = statedValue(schema);
      if (stated !== undefined) return stated;

      const type = Array.isArray(schema.type) ? str(schema.type.find((item) => item !== 'null')) : str(schema.type);
      const choices = [...list(schema.oneOf), ...list(schema.anyOf)];
      const choice = choices.find((item) => obj(item).type !== 'null');
      const parts = [...list(schema.allOf), ...(choice ? [choice] : [])].map((part) => visit(part, depth + 1));

      if (type === 'object' || isObj(schema.properties) || parts.some(isObj)) {
        const result: Obj = Object.assign({}, ...parts.filter(isObj));
        for (const [key, property] of Object.entries(obj(schema.properties))) {
          if (resolve(property).readOnly === true) continue;
          const sample = visit(property, depth + 1);
          if (sample !== undefined) result[key] = sample;
        }
        return result;
      }
      if (type === 'array' || schema.items) {
        const item = visit(schema.items, depth + 1);
        return item === undefined ? [] : [item];
      }
      if (type === 'integer' || type === 'number') return typeof schema.minimum === 'number' ? schema.minimum : 0;
      if (type === 'boolean') return true;
      if (type === 'string') return STRING_FORMATS[str(schema.format)] ?? 'string';
      return parts.find((part) => part !== undefined);
    } finally {
      if (ref) active.delete(ref);
    }
  };

  return visit(input, 0);
}

function isFileSchema(value: unknown, resolve: Resolve): boolean {
  const schema = resolve(value);
  if (schema.type === 'array') return isFileSchema({ ...resolve(schema.items), items: undefined }, resolve);
  return schema.type === 'file' || schema.format === 'binary' || (typeof schema.contentMediaType === 'string' && !schema.contentEncoding);
}

function schemaProperties(value: unknown, resolve: Resolve, depth = 0): Obj {
  if (depth > MAX_DEPTH) return {};
  const schema = resolve(value);
  return Object.assign({}, ...list(schema.allOf).map((part) => schemaProperties(part, resolve, depth + 1)), obj(schema.properties));
}

function formFields(schema: unknown, example: unknown, multipart: boolean, resolve: Resolve): FormField[] {
  const properties = schemaProperties(schema, resolve);
  const values = obj(example ?? sampleSchema(schema, resolve));
  return [...new Set([...Object.keys(properties), ...Object.keys(values)])].flatMap((name): FormField[] => {
    if (multipart && isFileSchema(properties[name], resolve)) return [{ id: crypto.randomUUID(), name, value: '', type: 'file' }];
    if (!Object.hasOwn(values, name)) return [];
    const value = values[name];
    return (Array.isArray(value) ? value : [value]).map((item) => ({ id: crypto.randomUUID(), name, value: toText(item), type: 'text' }));
  });
}

function serverUrl(server: unknown): string {
  const { url, variables } = obj(server);
  return str(url)
    .replace(/\{([^{}]+)\}/g, (match, name: string) => toText(obj(obj(variables)[name]).default) || match)
    .replace(/\/+$/, '');
}

function baseUrlOf(root: Obj, isSwagger: boolean): string {
  if (!isSwagger) return serverUrl(list(root.servers)[0]);
  const schemes = list(root.schemes).map(str);
  const scheme = !schemes.length || schemes.includes('https') ? 'https' : schemes[0]!;
  const host = str(root.host);
  return `${host ? `${scheme}://${host}` : ''}${str(root.basePath)}`.replace(/\/+$/, '');
}

function parameterValue(parameter: Obj, resolve: Resolve): unknown {
  const example = mediaExample(parameter, resolve) ?? parameter['x-example'];
  if (example !== undefined) return example;
  const media = resolve(Object.values(obj(parameter.content))[0]);
  if (isObj(parameter.content)) return JSON.stringify(mediaExample(media, resolve) ?? sampleSchema(media.schema, resolve));
  // Swagger 2.0 puts the schema keywords on the parameter itself.
  const schema = parameter.schema ? resolve(parameter.schema) : parameter;
  return statedValue(schema) ?? statedValue(resolve(schema.items));
}

function queryPairs(parameter: Obj, value: unknown, isSwagger: boolean): string[] {
  const name = str(parameter.name);
  const pair = (key: string, text: string) => `${encodeURIComponent(key)}=${text}`;
  const encode = (item: unknown) => encodeURIComponent(toText(item));
  if (Array.isArray(value)) {
    const repeat = isSwagger ? parameter.collectionFormat === 'multi' : parameter.explode !== false && (!parameter.style || parameter.style === 'form');
    if (repeat) return value.map((item) => pair(name, encode(item)));
    const separator = { ssv: '%20', spaceDelimited: '%20', tsv: '%09', pipes: '%7C', pipeDelimited: '%7C' }[str(parameter.collectionFormat) || str(parameter.style)] ?? ',';
    return [pair(name, value.map(encode).join(separator))];
  }
  if (isObj(value)) {
    if (parameter.style === 'deepObject') return Object.entries(value).map(([key, item]) => pair(`${name}[${key}]`, encode(item)));
    if (parameter.explode !== false) return Object.entries(value).map(([key, item]) => pair(key, encode(item)));
    return [pair(name, Object.entries(value).flat().map(encode).join(','))];
  }
  return [pair(name, encode(value))];
}

type Scheme = { kind: 'bearer' } | { kind: 'basic' } | { kind: 'apiKey'; in: string; name: string; variable: string } | { kind: 'unsupported'; label: string };

function securitySchemes(root: Obj, isSwagger: boolean, resolve: Resolve): Map<string, Scheme> {
  const schemes = new Map<string, Scheme>();
  const taken = new Set(['baseUrl', 'token', 'username', 'password']);
  for (const [id, value] of Object.entries(obj(isSwagger ? root.securityDefinitions : obj(root.components).securitySchemes))) {
    const source = resolve(value);
    const type = str(source.type);
    const http = type === 'http' ? str(source.scheme).toLowerCase() : type;
    if (http === 'bearer' || http === 'basic') schemes.set(id, { kind: http });
    else if (type === 'apiKey' && str(source.name) && ['header', 'query', 'cookie'].includes(str(source.in))) {
      let variable = id.replace(/[{}\s]+/g, '_');
      while (taken.has(variable)) variable += '_key';
      taken.add(variable);
      schemes.set(id, { kind: 'apiKey', in: str(source.in), name: str(source.name), variable });
    } else schemes.set(id, { kind: 'unsupported', label: `${id}: ${http || 'unknown'} auth` });
  }
  return schemes;
}

export function parseOpenApi(input: unknown): OpenApiImport {
  const root = obj(input);
  const isSwagger = root.openapi === undefined && Number(root.swagger) === 2;
  // Unquoted YAML versions arrive as numbers (3.0 becomes 3).
  if (!isSwagger && !/^3(\.[01](\..*)?)?$/.test(String(root.openapi))) {
    throw new Error('Unsupported API spec version (OpenAPI 3.0, 3.1 or Swagger 2.0 expected).');
  }

  const skipped: string[] = [];
  const skip = (note: string) => { if (!skipped.includes(note)) skipped.push(note); };
  const resolve = resolver(root, skip);
  const variables = new Map<string, EnvVariable>();
  const define = (key: string, value = '', secret = false) => {
    const existing = variables.get(key);
    if (!existing) variables.set(key, { key, value, secret, enabled: true });
    else if (!existing.value) existing.value = value;
  };
  define('baseUrl', baseUrlOf(root, isSwagger));

  const schemes = securitySchemes(root, isSwagger, resolve);
  const reserved = new Set(['baseUrl']);
  for (const scheme of schemes.values()) {
    if (scheme.kind === 'bearer') reserved.add('token');
    if (scheme.kind === 'basic') reserved.add('username').add('password');
    if (scheme.kind === 'apiKey') reserved.add(scheme.variable);
  }
  const pathVariable = (name: string) => (reserved.has(name) ? `path_${name}` : name);

  const applySecurity = (request: ApiRequest, query: string[], security: unknown) => {
    const options = list(security).map((option) => Object.keys(obj(option)));
    const find = (id: string): Scheme => schemes.get(id) ?? { kind: 'unsupported', label: `${id}: undefined auth` };
    const chosen = options.find((ids) => ids.length && ids.every((id) => find(id).kind !== 'unsupported'))
      ?? (options.some((ids) => !ids.length) ? undefined : options[0]);
    for (const scheme of (chosen ?? []).map(find)) {
      if (scheme.kind === 'unsupported') skip(scheme.label);
      else if (scheme.kind === 'bearer') {
        request.auth = { type: 'bearer', token: '{{token}}', username: '', password: '' };
        define('token', '', true);
      } else if (scheme.kind === 'basic') {
        request.auth = { type: 'basic', token: '', username: '{{username}}', password: '{{password}}' };
        define('username');
        define('password', '', true);
      } else {
        const value = `{{${scheme.variable}}}`;
        if (scheme.in === 'header') request.headers.push({ name: scheme.name, value });
        else if (scheme.in === 'query') query.push(`${encodeURIComponent(scheme.name)}=${value}`);
        else request.cookies.push({ name: scheme.name, value });
        define(scheme.variable, '', true);
      }
    }
  };

  const applyBody = (request: ApiRequest, content: Obj) => {
    const entries = Object.entries(content).map(([key, media]) => ({ type: key.split(';')[0]!.trim().toLowerCase(), media: resolve(media) }));
    const entry = entries.find(({ type }) => isJson(type)) ?? entries.find(({ type }) => type === FORM) ?? entries.find(({ type }) => type === MULTIPART) ?? entries[0];
    if (!entry) return;
    if (['GET', 'HEAD', 'TRACE'].includes(request.method)) {
      // Some generators declare an empty body on every GET; only report ones with content.
      const sample = mediaExample(entry.media, resolve) ?? sampleSchema(entry.media.schema, resolve);
      if (sample !== undefined && !(isObj(sample) && !Object.keys(sample).length)) skip(`${request.name}: ${request.method} body`);
      return;
    }
    const { type, media } = entry;
    const example = mediaExample(media, resolve);
    if (type === FORM || type === MULTIPART) {
      request.bodyMode = type === FORM ? 'urlencoded' : 'form-data';
      request.formFields = formFields(media.schema, example, type === MULTIPART, resolve);
      if (request.formFields.some((field) => field.type === 'file')) skip(`${request.name}: select file fields before sending`);
      if (type === FORM) request.headers.push({ name: 'Content-Type', value: FORM });
      return;
    }
    // Wildcards such as */* say nothing about the format; JSON is the useful guess.
    const contentType = type.includes('*') ? 'application/json' : type;
    request.headers.push({ name: 'Content-Type', value: contentType });
    if (isJson(contentType)) {
      const value = example ?? sampleSchema(media.schema, resolve);
      if (value !== undefined) request.body = typeof value === 'string' && example !== undefined ? value : JSON.stringify(value, null, 2);
    } else if (type === 'application/octet-stream' || isFileSchema(media.schema, resolve)) {
      request.bodyMode = 'binary';
      skip(`${request.name}: select the body file before sending`);
    } else {
      const value = example ?? statedValue(resolve(media.schema));
      if (typeof value === 'string') request.body = value;
      else skip(`${request.name}: ${type} body needs filling in`);
    }
  };

  /** Rewrites Swagger 2.0 body and formData parameters as OpenAPI 3 content. */
  const swaggerContent = (operation: Obj, parameters: Obj[]): Obj => {
    const consumes = (Array.isArray(operation.consumes) ? operation.consumes : list(root.consumes)).map(str).filter(Boolean);
    const body = parameters.find((parameter) => parameter.in === 'body');
    if (body) return Object.fromEntries((consumes.length ? consumes : ['application/json']).map((type) => [type, { schema: body.schema }]));
    const form = parameters.filter((parameter) => parameter.in === 'formData');
    if (!form.length) return {};
    const type = form.some((parameter) => parameter.type === 'file') || (consumes.includes(MULTIPART) && !consumes.includes(FORM)) ? MULTIPART : FORM;
    return { [type]: { schema: { type: 'object', properties: Object.fromEntries(form.map((parameter) => [str(parameter.name), parameter])) } } };
  };

  const requests: ApiRequest[] = [];
  for (const [path, pathValue] of Object.entries(obj(root.paths))) {
    if (!path.startsWith('/')) continue;
    const pathItem = resolve(pathValue);
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!METHODS.includes(method) || !isObj(operation)) continue;
      const label = `${method.toUpperCase()} ${path}`;
      if (method === 'trace') {
        skip(`${label}: browsers cannot send TRACE`);
        continue;
      }
      const request = createRequest();
      request.method = method.toUpperCase();
      const title = str(operation.summary).trim() || str(operation.operationId).trim() || label;
      const tag = str(list(operation.tags)[0]).trim();
      request.name = tag ? `${tag} / ${title}` : title;

      const merged = new Map<string, Obj>();
      for (const value of [...list(pathItem.parameters), ...list(operation.parameters)]) {
        const parameter = resolve(value);
        if (str(parameter.name)) merged.set(`${str(parameter.in)}:${str(parameter.name)}`, parameter);
      }
      const parameters = [...merged.values()];

      const query: string[] = [];
      for (const parameter of parameters) {
        const name = str(parameter.name);
        if (parameter.in === 'path') continue;
        if (parameter.required !== true) continue;
        const value = parameterValue(parameter, resolve);
        if (parameter.in === 'query') query.push(...queryPairs(parameter, value, isSwagger));
        else if (parameter.in === 'cookie') request.cookies.push({ name, value: toText(value) });
        else if (parameter.in === 'header' && !['accept', 'content-type'].includes(name.toLowerCase())) request.headers.push({ name, value: Array.isArray(value) ? value.map(toText).join(',') : toText(value) });
      }

      applySecurity(request, query, operation.security ?? root.security);
      // Configured auth supplies this header, so a declared one would only duplicate it.
      if (request.auth.type !== 'none') request.headers = request.headers.filter((header) => header.name.toLowerCase() !== 'authorization');
      applyBody(request, isSwagger ? swaggerContent(operation, parameters) : obj(resolve(operation.requestBody).content));

      const ownServer = serverUrl(list(operation.servers)[0] ?? list(pathItem.servers)[0]);
      const isAbsolute = /^https?:\/\//i.test(ownServer);
      if (ownServer && !isAbsolute) skip(`${request.name}: relative server ${ownServer}`);
      const route = path.replace(/\{([^{}]+)\}/g, (_, name: string) => {
        const value = parameterValue(merged.get(`path:${name}`) ?? {}, resolve);
        define(pathVariable(name), Array.isArray(value) ? value.map(toText).join(',') : toText(value));
        return `{{${pathVariable(name)}}}`;
      });
      request.url = `${isAbsolute ? ownServer : '{{baseUrl}}'}${route}${query.length ? `${route.includes('?') ? '&' : '?'}${query.join('&')}` : ''}`;
      requests.push(request);
    }
  }
  if (Object.keys(obj(root.webhooks)).length) skip('webhooks');

  return {
    collection: { id: crypto.randomUUID(), name: str(obj(root.info).title).trim() || 'Imported API', requests },
    skipped,
    variables: [...variables.values()],
  };
}
