import type { GraphqlBody } from './graphql';
import type { StoredResponse } from './response';

export type HeaderPair = {
  name: string;
  value: string;
};

export type FormField = {
  id: string;
  name: string;
  value: string;
  type: 'text' | 'file';
  fileName?: string;
};

export type AuthConfig = {
  type: 'none' | 'bearer' | 'basic';
  token: string;
  username: string;
  password: string;
};

export type ApiRequest = {
  id: string;
  name: string;
  method: string;
  url: string;
  headers: HeaderPair[];
  auth: AuthConfig;
  cookies: HeaderPair[];
  body: string;
  bodyMode?: 'raw' | 'graphql' | 'form-data' | 'urlencoded' | 'binary';
  formFields?: FormField[];
  bodyFileName?: string;
  graphql?: GraphqlBody;
  sourceCurl: string;
  updatedAt: number;
  lastResponse?: StoredResponse;
  examples?: StoredResponse[];
};

export type SavedCollection = {
  id: string;
  name: string;
  requests: ApiRequest[];
};

export function createRequest(): ApiRequest {
  return {
    id: crypto.randomUUID(),
    name: 'Untitled request',
    method: 'GET',
    url: '',
    headers: [],
    auth: { type: 'none', token: '', username: '', password: '' },
    cookies: [],
    body: '',
    sourceCurl: '',
    updatedAt: Date.now(),
  };
}