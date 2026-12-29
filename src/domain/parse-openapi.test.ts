import { describe, expect, it } from 'vitest';
import { isOpenApi, parseImportText, parseOpenApi } from './parse-openapi';

type Extra = Record<string, unknown>;
const spec = (paths: Extra, extra: Extra = {}) => ({ openapi: '3.0.3', info: { title: 'Shop', version: '1' }, servers: [{ url: 'https://api.shop.com/v1/' }], paths, ...extra });
const only = (input: unknown) => parseOpenApi(input).collection.requests[0]!;
const value = (input: unknown, key: string) => parseOpenApi(input).variables.find((item) => item.key === key)?.value;
const jsonBody = (schema: unknown, extra: Extra = {}) => ({ requestBody: { content: { 'application/json': { schema, ...extra } } } });
const sampled = (schema: unknown, extra: Extra = {}) => JSON.parse(only(spec({ '/a': { post: jsonBody(schema) } }, extra)).body);

describe('parseImportText', () => {
  it('reads JSON and YAML, including merge keys', () => {
    expect(parseImportText('{"a":1}')).toEqual({ a: 1 });
    expect(parseImportText('base: &b\n  x: 1\nuse:\n  <<: *b\n  y: 2\n')).toEqual({ base: { x: 1 }, use: { x: 1, y: 2 } });
  });
  it('rejects text that is neither', () => {
    expect(() => parseImportText('{"a": [1, }')).toThrow(/JSON or YAML/);
  });
});

describe('versions', () => {
  it('recognises specs by content', () => {
    expect(isOpenApi({ openapi: '3.1.0' })).toBe(true);
    expect(isOpenApi({ swagger: 2 })).toBe(true);
    expect(isOpenApi({ info: {} })).toBe(false);
    expect(isOpenApi(null)).toBe(false);
  });
  it('accepts unquoted YAML versions and rejects others', () => {
    for (const openapi of [3, 3.1, '3.0', '3.1.1']) expect(parseOpenApi({ ...spec({}), openapi }).collection.name).toBe('Shop');
    for (const openapi of ['3.2.0', '4.0.0', '3.10.0']) expect(() => parseOpenApi({ ...spec({}), openapi })).toThrow(/3\.0, 3\.1/);
    expect(() => parseOpenApi({ swagger: '1.2' })).toThrow(/3\.0, 3\.1/);
  });
});

describe('requests', () => {
  it('maps name, method, url and path parameters', () => {
    const input = spec({
      '/users/{id}': {
        parameters: [{ $ref: '#/components/parameters/Id' }],
        get: { tags: ['Users', 'x'], summary: 'Get user' },
        delete: { operationId: 'deleteUser' },
        put: {},
      },
      '/x/{slug}': { get: {} },
    }, { components: { parameters: { Id: { name: 'id', in: 'path', required: true, schema: { type: 'integer', example: 7 } } } } });
    const { collection, variables } = parseOpenApi(input);
    expect(collection.requests.map(({ name, method, url }) => [name, method, url])).toEqual([
      ['Users / Get user', 'GET', '{{baseUrl}}/users/{{id}}'],
      ['deleteUser', 'DELETE', '{{baseUrl}}/users/{{id}}'],
      ['PUT /users/{id}', 'PUT', '{{baseUrl}}/users/{{id}}'],
      ['GET /x/{slug}', 'GET', '{{baseUrl}}/x/{{slug}}'],
    ]);
    expect(variables.map((item) => [item.key, item.value])).toEqual([['baseUrl', 'https://api.shop.com/v1'], ['id', '7'], ['slug', '']]);
  });

  it('includes only required query and header parameters, with operation parameters overriding', () => {
    const request = only(spec({ '/s': {
      parameters: [{ name: 'q', in: 'query', required: true, example: 'old' }],
      get: { parameters: [
        { name: 'q', in: 'query', required: true, example: 'a b&c' },
        { name: 'tag', in: 'query', required: true, schema: { type: 'array' }, example: ['x', 'y'] },
        { name: 'ids', in: 'query', required: true, explode: false, example: [1, 2] },
        { name: 'page', in: 'query', example: 1 },
        { name: 'X-Tenant', in: 'header', required: true, schema: { enum: ['acme'] } },
        { name: 'X-Opt', in: 'header' },
        { name: 'Accept', in: 'header', required: true },
      ] },
    } }));
    expect(request.url).toBe('{{baseUrl}}/s?q=a%20b%26c&tag=x&tag=y&ids=1,2');
    expect(request.headers).toEqual([{ name: 'X-Tenant', value: 'acme' }]);
  });

  it('uses item enums for array parameters', () => {
    expect(only(spec({ '/s': { get: { parameters: [{ name: 'st', in: 'query', required: true, schema: { type: 'array', items: { enum: ['open'] } } }] } } })).url).toBe('{{baseUrl}}/s?st=open');
  });

  it('fills server variables, honours operation servers and tolerates relative ones', () => {
    expect(value(spec({}, { servers: [{ url: 'https://{r}.x.com', variables: { r: { default: 'eu' } } }] }), 'baseUrl')).toBe('https://eu.x.com');
    expect(value(spec({}, { servers: [{ url: '/api/v3' }] }), 'baseUrl')).toBe('/api/v3');
    expect(value(spec({}, { servers: undefined }), 'baseUrl')).toBe('');
    expect(only(spec({ '/f': { post: { servers: [{ url: 'https://files.x.com' }] } } })).url).toBe('https://files.x.com/f');
  });
});

describe('bodies', () => {
  it('prefers explicit examples', () => {
    expect(JSON.parse(only(spec({ '/a': { post: jsonBody({}, { example: { a: 1 } }) } })).body)).toEqual({ a: 1 });
    expect(JSON.parse(only(spec({ '/a': { post: jsonBody({}, { examples: { one: { value: { b: 2 } } } }) } })).body)).toEqual({ b: 2 });
    expect(only(spec({ '/a': { post: jsonBody({ type: 'object' }) } })).headers).toEqual([{ name: 'Content-Type', value: 'application/json' }]);
  });

  it('samples schemas: refs, allOf, oneOf, enums, readOnly, 3.1 type arrays', () => {
    const extra = { components: { schemas: { Base: { type: 'object', properties: { id: { type: 'integer', readOnly: true }, name: { type: 'string', example: 'Ann' } } } } } };
    expect(sampled({
      allOf: [{ $ref: '#/components/schemas/Base' }],
      properties: {
        role: { enum: ['admin', 'user'] }, on: { type: ['null', 'boolean'] }, n: { type: 'number', minimum: 3 },
        tags: { type: 'array', items: { type: 'string' } }, pick: { oneOf: [{ type: 'null' }, { type: 'integer' }] }, c: { const: 'k' },
      },
    }, extra)).toEqual({ name: 'Ann', role: 'admin', on: true, n: 3, tags: ['string'], pick: 0, c: 'k' });
  });

  it('stops at recursive schemas and bounds wide ones', () => {
    const Node = { type: 'object', properties: { v: { type: 'integer' }, next: { $ref: '#/components/schemas/Node' }, kids: { type: 'array', items: { $ref: '#/components/schemas/Node' } } } };
    expect(sampled({ $ref: '#/components/schemas/Node' }, { components: { schemas: { Node } } })).toEqual({ v: 0, kids: [] });
    const schemas: Extra = { S20: { type: 'string' } };
    for (let i = 0; i < 20; i++) schemas[`S${i}`] = { type: 'object', properties: Object.fromEntries('abcdefgh'.split('').map((key) => [key, { $ref: `#/components/schemas/S${i + 1}` }])) };
    expect(only(spec({ '/a': { post: jsonBody({ $ref: '#/components/schemas/S0' }) } }, { components: { schemas } })).body.length).toBeLessThan(200_000);
  });

  it('maps urlencoded and multipart fields', () => {
    const schema = { type: 'object', properties: { note: { type: 'string', example: 'hi' }, doc: { type: 'string', format: 'binary' } } };
    const form = only(spec({ '/a': { post: { requestBody: { content: { 'application/x-www-form-urlencoded': { schema: { properties: { note: schema.properties.note } } } } } } } }));
    expect(form.bodyMode).toBe('urlencoded');
    expect(form.formFields).toMatchObject([{ name: 'note', value: 'hi', type: 'text' }]);
    const { collection, skipped } = parseOpenApi(spec({ '/a': { post: { summary: 'Up', requestBody: { content: { 'multipart/form-data': { schema } } } } } }));
    expect(collection.requests[0]!.bodyMode).toBe('form-data');
    expect(collection.requests[0]!.headers).toEqual([]);
    expect(collection.requests[0]!.formFields).toMatchObject([{ name: 'note', type: 'text' }, { name: 'doc', type: 'file', value: '' }]);
    expect(skipped).toEqual(['Up: select file fields before sending']);
  });

  it('reports bodies it cannot build', () => {
    const { skipped } = parseOpenApi(spec({ '/a': { get: { summary: 'G', ...jsonBody({ type: 'string' }) }, head: { summary: 'Empty', ...jsonBody({ type: 'object', properties: {} }) }, post: { summary: 'X', requestBody: { content: { 'application/xml': { schema: {} } } } }, trace: {} } }));
    expect(skipped).toEqual(['G: GET body', 'X: application/xml body needs filling in', 'TRACE /a: browsers cannot send TRACE']);
  });
});

describe('auth', () => {
  const secured = (scheme: Extra, op: Extra = {}) => spec({ '/a': { get: op } }, { security: [{ main: [] }], components: { securitySchemes: { main: scheme } } });

  it('maps bearer, basic and api keys to variables', () => {
    expect(only(secured({ type: 'http', scheme: 'Bearer' })).auth).toMatchObject({ type: 'bearer', token: '{{token}}' });
    expect(only(secured({ type: 'http', scheme: 'basic' })).auth).toMatchObject({ type: 'basic', username: '{{username}}', password: '{{password}}' });
    expect(only(secured({ type: 'apiKey', in: 'header', name: 'X-Key' })).headers).toEqual([{ name: 'X-Key', value: '{{main}}' }]);
    expect(only(secured({ type: 'apiKey', in: 'query', name: 'key' })).url).toBe('{{baseUrl}}/a?key={{main}}');
    expect(only(secured({ type: 'apiKey', in: 'cookie', name: 'sid' })).cookies).toEqual([{ name: 'sid', value: '{{main}}' }]);
    expect(parseOpenApi(secured({ type: 'apiKey', in: 'header', name: 'X-Key' })).variables.at(-1)).toEqual({ key: 'main', value: '', secret: true, enabled: true });
  });

  it('lets an operation opt out, and reports each unsupported scheme once', () => {
    expect(only(secured({ type: 'http', scheme: 'bearer' }, { security: [] })).auth.type).toBe('none');
    const { skipped } = parseOpenApi(spec({ '/a': { get: {}, post: {} } }, { security: [{ o: [] }], components: { securitySchemes: { o: { type: 'oauth2' } } } }));
    expect(skipped).toEqual(['o: oauth2 auth']);
  });

  it('chooses a supported alternative', () => {
    const input = spec({ '/a': { get: { security: [{ o: [] }, { b: [] }] } } }, { components: { securitySchemes: { o: { type: 'oauth2' }, b: { type: 'http', scheme: 'bearer' } } } });
    expect(only(input).auth.type).toBe('bearer');
    expect(parseOpenApi(input).skipped).toEqual([]);
  });

  it('keeps path parameters apart from auth variables', () => {
    const input = spec({ '/u/{username}': { get: {} } }, { security: [{ b: [] }], components: { securitySchemes: { b: { type: 'http', scheme: 'basic' } } } });
    expect(only(input).url).toBe('{{baseUrl}}/u/{{path_username}}');
  });
});

describe('Swagger 2.0', () => {
  it('maps host, body, form data and auth', () => {
    const input = {
      swagger: '2.0', info: { title: 'Old' }, host: 'old.com', basePath: '/v2', schemes: ['http', 'https'], consumes: ['application/json'],
      securityDefinitions: { b: { type: 'basic' } }, security: [{ b: [] }],
      definitions: { Pet: { type: 'object', properties: { name: { type: 'string' } } } },
      paths: {
        '/pets': { post: { parameters: [{ in: 'body', name: 'body', schema: { $ref: '#/definitions/Pet' } }] } },
        '/up': { post: { consumes: ['multipart/form-data'], parameters: [{ in: 'formData', name: 'f', type: 'file' }, { in: 'formData', name: 'n', type: 'string', default: 'z' }] } },
        '/form': { post: { parameters: [{ in: 'formData', name: 'n', type: 'integer' }] } },
        '/q': { get: { parameters: [{ in: 'query', name: 's', required: true, type: 'array', default: ['a', 'b'], collectionFormat: 'multi' }] } },
      },
    };
    const { collection, variables } = parseOpenApi(input);
    const [pets, up, form, query] = collection.requests;
    expect(variables[0]).toMatchObject({ key: 'baseUrl', value: 'https://old.com/v2' });
    expect(JSON.parse(pets!.body)).toEqual({ name: 'string' });
    expect(pets!.auth.type).toBe('basic');
    expect(up!.formFields).toMatchObject([{ name: 'f', type: 'file' }, { name: 'n', value: 'z' }]);
    expect(form!.bodyMode).toBe('urlencoded');
    expect(query!.url).toBe('{{baseUrl}}/q?s=a&s=b');
  });
});

describe('references', () => {
  it('reports external and broken refs once without failing', () => {
    const { collection, skipped } = parseOpenApi(spec({ '/a': { post: jsonBody({ $ref: './pet.yaml#/Pet' }), put: jsonBody({ $ref: './pet.yaml#/Pet' }) }, '/b': { $ref: '#/nope' } }));
    expect(collection.requests).toHaveLength(2);
    expect(skipped).toEqual(['unresolved reference ./pet.yaml#/Pet', 'unresolved reference #/nope']);
  });
  it('survives circular reference chains', () => {
    expect(parseOpenApi(spec({ '/a': { $ref: '#/paths/~1a' } })).skipped).toEqual(['unresolved reference #/paths/~1a']);
  });
});
