import type { ApiRequest, SavedCollection } from '../domain/request';
import type { StoredResponse } from '../domain/response';

const STORAGE_KEY = 'collections.v1';
const SECRET_FIELD = /auth|cookie|token|secret|password|passwd|credential|session|api[_-]?key/i;

export async function loadCollections(): Promise<SavedCollection[]> {
  await browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const stored = await browser.storage.local.get(STORAGE_KEY);
  return (stored[STORAGE_KEY] as SavedCollection[] | undefined) ?? [];
}

export async function saveCollections(collections: SavedCollection[]): Promise<void> {
  await browser.storage.local.set({ [STORAGE_KEY]: collections });
}

export function createCollectionId(): string {
  return crypto.randomUUID();
}

function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    for (const key of Array.from(url.searchParams.keys())) {
      if (SECRET_FIELD.test(key)) url.searchParams.set(key, '[REDACTED]');
    }
    return url.toString();
  } catch {
    return value;
  }
}

function redactResponse(response: StoredResponse): StoredResponse {
  return { ...response, headers: response.headers.filter((header) => !SECRET_FIELD.test(header.name)) };
}

export function exportCollections(collections: SavedCollection[], includeSecrets: boolean): string {
  const exported = collections.map((collection) => ({
    ...collection,
    requests: collection.requests.map((request: ApiRequest) => {
      if (includeSecrets) return request;
      return {
        ...request,
        url: redactUrl(request.url),
        sourceCurl: '',
        auth: { ...request.auth, token: '', password: '' },
        cookies: request.cookies.map((cookie) => ({ ...cookie, value: '' })),
        headers: request.headers.filter((header) => !SECRET_FIELD.test(header.name)),
        ...(request.lastResponse ? { lastResponse: redactResponse(request.lastResponse) } : {}),
        ...(request.examples ? { examples: request.examples.map(redactResponse) } : {}),
      };
    }),
  }));

  return JSON.stringify({ format: 'apivu-collection', version: 1, collections: exported }, null, 2);
}

function isPair(value: unknown): value is { name: string; value: string } {
  if (typeof value !== 'object' || value === null) return false;
  const pair = value as Record<string, unknown>;
  return typeof pair.name === 'string' && typeof pair.value === 'string';
}

function isApiRequest(value: unknown): value is ApiRequest {
  if (typeof value !== 'object' || value === null) return false;
  const request = value as Record<string, unknown>;
  const auth = request.auth;
  const authRecord = typeof auth === 'object' && auth !== null ? auth as Record<string, unknown> : null;
  return typeof request.id === 'string'
    && typeof request.name === 'string'
    && typeof request.method === 'string'
    && typeof request.url === 'string'
    && typeof request.body === 'string'
    && typeof request.sourceCurl === 'string'
    && typeof request.updatedAt === 'number'
    && Array.isArray(request.headers) && request.headers.every(isPair)
    && Array.isArray(request.cookies) && request.cookies.every(isPair)
    && authRecord !== null
    && ['none', 'bearer', 'basic'].includes(authRecord.type as string)
    && typeof authRecord.token === 'string'
    && typeof authRecord.username === 'string'
    && typeof authRecord.password === 'string'
    && (request.formFields === undefined || (Array.isArray(request.formFields) && request.formFields.every((field) => {
      if (typeof field !== 'object' || field === null) return false;
      const item = field as Record<string, unknown>;
      return typeof item.id === 'string'
        && typeof item.name === 'string'
        && typeof item.value === 'string'
        && ['text', 'file'].includes(item.type as string)
        && (item.fileName === undefined || typeof item.fileName === 'string');
    })));
}

export function parseApiVuCollections(value: unknown): SavedCollection[] {
  if (typeof value !== 'object' || value === null) throw new Error('Not an apiVU collection export.');
  const input = value as Record<string, unknown>;
  if (input.format !== 'apivu-collection' || input.version !== 1 || !Array.isArray(input.collections)) {
    throw new Error('Not an apiVU collection export.');
  }
  const collections = input.collections;
  if (!collections.every((collection) => {
    if (typeof collection !== 'object' || collection === null) return false;
    const item = collection as Record<string, unknown>;
    return typeof item.id === 'string'
      && typeof item.name === 'string'
      && Array.isArray(item.requests)
      && item.requests.every(isApiRequest);
  })) {
    throw new Error('This apiVU collection export has an invalid structure.');
  }
  return collections as SavedCollection[];
}

export function mergeImportedCollection(existing: SavedCollection[], imported: SavedCollection): SavedCollection[] {
  if (imported.requests.length === 0) return existing;
  const requests = imported.requests.map((request) => ({ ...request, id: crypto.randomUUID() }));
  const match = existing.find((collection) => collection.name.toLowerCase() === imported.name.toLowerCase());
  if (!match) return [...existing, { id: createCollectionId(), name: imported.name, requests }];
  return existing.map((collection) => (collection === match ? { ...collection, requests: [...collection.requests, ...requests] } : collection));
}
