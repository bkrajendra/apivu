import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  Folder,
  FolderOpen,
  Github,
  History,
  Layers,
  Maximize2,
  Moon,
  PanelRight,
  Rocket,
  Pencil,
  Plus,
  Save,
  Search,
  Send,
  Settings,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { JsonEditor, type ThemeConfig } from 'modern-json-react';
import 'modern-json-react/styles.css';
import { parseCurl } from '../../src/domain/parse-curl';
import { parseMultipartBody } from '../../src/domain/parse-multipart';
import { blankPathVariables, createEnvironment, createVariable, lookupVariable, resolveRequest, type Environment, type EnvVariable } from '../../src/domain/environment';
import { applyGraphql, createGraphqlBody } from '../../src/domain/graphql';
import { displayRequestBody, generateRequestCode, type CodeLanguage } from '../../src/domain/request-code';
import { toResponseView, toStoredResponse, type ResponseView } from '../../src/domain/response';
import { VarInput } from './VarInput';
import { isOpenApi, parseImportText, parseOpenApi } from '../../src/domain/parse-openapi';
import { isPostmanEnvironment, parsePostman, parsePostmanEnvironment } from '../../src/domain/parse-postman';
import { type ApiRequest, type FormField, type HeaderPair, type SavedCollection } from '../../src/domain/request';
import { createCollectionId, exportCollections, loadCollections, mergeImportedCollection, parseApiVuCollections, saveCollections } from '../../src/storage/collections';
import { loadEnvironments, mergeImportedEnvironment, saveEnvironments } from '../../src/storage/environments';
import { addHistoryEntry, loadHistory, saveHistory, type HistoryEntry } from '../../src/storage/history';
import './App.css';

const tabs = ['Params', 'Headers', 'Auth', 'Cookies', 'Body'] as const;
type RequestTab = (typeof tabs)[number];
type View = 'requests' | 'collections' | 'environments' | 'history' | 'settings';
type ThemePreference = 'system' | 'light' | 'dark';
type ResponseData = ResponseView;
const secretField = /auth|cookie|token|secret|password|passwd|credential|session|api[_-]?key/i;
const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

const navItems: { view: View; label: string; icon: ReactNode }[] = [
  { view: 'requests', label: 'Requests', icon: <FileCode2 size={17} strokeWidth={1.85} /> },
  { view: 'collections', label: 'Collections', icon: <Folder size={17} strokeWidth={1.85} /> },
  { view: 'environments', label: 'Environments', icon: <Layers size={17} strokeWidth={1.85} /> },
  { view: 'history', label: 'History', icon: <History size={17} strokeWidth={1.85} /> },
];

// The editor applies its theme as inline CSS variables, so brand colours are passed in rather than set in CSS.
const editorThemes: Record<'light' | 'dark', ThemeConfig> = {
  light: {
    name: 'apivu-light', bg: '#FFFFFF', fg: '#172033', border: '#E3E8EF', gutterBg: '#F8FAFC', gutterFg: '#8B98A9',
    selection: 'rgba(0, 122, 255, 0.16)', cursor: '#007AFF', keyColor: '#175CD3', stringColor: '#218345', numberColor: '#B45309',
    booleanColor: '#7651D6', nullColor: '#7651D6', bracketColor: '#64748B', bracketMatchBg: 'rgba(0, 122, 255, 0.14)',
    errorColor: '#D9363E', warningColor: '#B96B05', successColor: '#16834A', treeLine: '#E3E8EF', treeHover: '#F2F6FA',
    treeSelected: '#EAF3FF', typeBadgeBg: '#F2F6FA',
  },
  dark: {
    name: 'apivu-dark', bg: '#10161E', fg: '#F3F6FA', border: '#2A3442', gutterBg: '#10161E', gutterFg: '#748195',
    selection: 'rgba(10, 132, 255, 0.28)', cursor: '#0A84FF', keyColor: '#79B8FF', stringColor: '#7EE787', numberColor: '#F2CC60',
    booleanColor: '#D2A8FF', nullColor: '#D2A8FF', bracketColor: '#A3AFBF', bracketMatchBg: 'rgba(10, 132, 255, 0.24)',
    errorColor: '#FF6B72', warningColor: '#F5B94C', successColor: '#3CCB7F', treeLine: '#2A3442', treeHover: '#202B38',
    treeSelected: '#152B43', typeBadgeBg: '#1B2430',
  },
};

function displayUrl(value: string, reveal: boolean): string {
  if (reveal) return value;
  try {
    const url = new URL(value);
    const userInfo = Boolean(url.username || url.password);
    url.username = '';
    url.password = '';
    const query = Array.from(url.searchParams.entries());
    const masked = query.some(([key]) => secretField.test(key));
    if (!userInfo && !masked) return value;
    url.search = '';
    query.forEach(([key, item]) => url.searchParams.append(key, secretField.test(key) ? '***' : item));
    return url.toString();
  } catch {
    return value;
  }
}

function readBody(response: Response, limit = 1_000_000): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const reader = response.body?.getReader();
    if (!reader) return resolve({ text: '', truncated: false });
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;

    const next = async () => {
      try {
        const { done, value } = await reader.read();
        if (done) return resolve({ text: text + decoder.decode(), truncated: false });
        const remaining = limit - bytes;
        if (value.byteLength > remaining) {
          text += decoder.decode(value.subarray(0, remaining), { stream: true });
          text += decoder.decode();
          await reader.cancel();
          return resolve({ text, truncated: true });
        }
        bytes += value.byteLength;
        text += decoder.decode(value, { stream: true });
        void next();
      } catch (error) {
        reject(error);
      }
    };

    void next();
  });
}

function basicAuthorization(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return `Basic ${btoa(binary)}`;
}

const isTabView = new URLSearchParams(window.location.search).get('view') === 'tab';

async function toggleViewMode() {
  if (isTabView) {
    const [{ id: windowId }, tab] = await Promise.all([browser.windows.getCurrent(), browser.tabs.getCurrent()]);
    await browser.sidePanel.open({ windowId: windowId! });
    if (tab?.id !== undefined) await browser.tabs.remove(tab.id);
  } else {
    await browser.tabs.create({ url: browser.runtime.getURL('/sidepanel.html?view=tab') });
    window.close();
  }
}

const MAX_JSON_EDITOR_BYTES = 1_000_000;

function prettyJson(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function isJsonDocument(text: string) {
  const trimmed = text.trim();
  if (!trimmed || !['{', '['].includes(trimmed[0]!)) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function formatBytes(text: string) {
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(timestamp: number) {
  const seconds = Math.round((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(timestamp).toLocaleDateString();
}

function methodClass(method: string) {
  return `method-badge method-${method.toLowerCase()}`;
}

function WarningsBadge({ warnings }: { warnings: string[] }) {
  const unique = [...new Set(warnings)];
  if (unique.length === 0) return null;
  return (
    <div className="warnings-badge">
      <button className="icon-button warnings-trigger" type="button" aria-label={`${unique.length} warning${unique.length === 1 ? '' : 's'}`} aria-describedby="warnings-popover">
        <AlertTriangle size={16} />
        <span className="warnings-count">{unique.length}</span>
      </button>
      <div className="warnings-popover" id="warnings-popover" role="tooltip">
        <p className="warnings-title">Warnings</p>
        <ul>{unique.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      </div>
    </div>
  );
}

function SegmentedControl<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={value === option.value} className={value === option.value ? 'is-selected' : ''} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-icon">{icon}</span>
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  );
}

function InlineEdit({ value, onChange, label, placeholder, className, icon, list }: { value: string; onChange: (value: string) => void; label: string; placeholder: string; className?: string; icon?: ReactNode; list?: string }) {
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);
  if (editing) {
    return (
      <span className={`inline-edit is-editing ${className ?? ''}`}>
        {icon}
        <input
          ref={inputRef}
          className="inline-edit-input"
          value={value}
          list={list}
          aria-label={label}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === 'Escape') setEditing(false); }}
        />
      </span>
    );
  }
  return (
    <button type="button" className={`inline-edit ${className ?? ''}`} onClick={() => setEditing(true)} title={`Edit ${label.toLowerCase()}`} aria-label={`${label}: ${value || placeholder}. Edit`}>
      {icon}
      <span className="inline-edit-text">{value.trim() || placeholder}</span>
      <Pencil className="inline-edit-pencil" size={14} aria-hidden="true" />
    </button>
  );
}

function App() {
  const [themePreference, setThemePreference] = useState<ThemePreference>('system');
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const theme: 'light' | 'dark' = themePreference === 'system' ? (systemDark ? 'dark' : 'light') : themePreference;
  const [view, setView] = useState<View>('requests');
  const [rawCurl, setRawCurl] = useState('');
  const [showParser, setShowParser] = useState(true);
  const [request, setRequest] = useState<ApiRequest | null>(null);
  const [urlFocused, setUrlFocused] = useState(false);
  const [activeTab, setActiveTab] = useState<RequestTab>('Params');
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [collections, setCollections] = useState<SavedCollection[]>([]);
  const [collectionSearch, setCollectionSearch] = useState('');
  const [expandedCollectionIds, setExpandedCollectionIds] = useState<Set<string>>(() => new Set());
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [keepHistory, setKeepHistory] = useState(true);
  const [collectionName, setCollectionName] = useState('My collection');
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [showSecrets, setShowSecrets] = useState(false);
  const [includeBrowserCookies, setIncludeBrowserCookies] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sendWarnings, setSendWarnings] = useState<string[]>([]);
  const [responseData, setResponseData] = useState<ResponseData | null>(null);
  const [requestCollapsed, setRequestCollapsed] = useState(false);
  const [responseCollapsed, setResponseCollapsed] = useState(false);
  const [responseTab, setResponseTab] = useState<'Body' | 'Headers'>('Body');
  const [bodyEditorMode, setBodyEditorMode] = useState<'code' | 'tree' | 'split'>('code');
  const [responseEditorMode, setResponseEditorMode] = useState<'code' | 'tree' | 'split'>('code');
  const [bodyView, setBodyView] = useState<'json' | 'raw' | null>(null);
  const [bodyFiles, setBodyFiles] = useState<Record<string, File>>({});
  const [bodyFile, setBodyFile] = useState<File | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [codeLanguage, setCodeLanguage] = useState<CodeLanguage>('curl');
  const [responseMode, setResponseMode] = useState<'Pretty' | 'Raw'>('Pretty');
  const [notice, setNotice] = useState('');
  const [exampleView, setExampleView] = useState('');
  const importInput = useRef<HTMLInputElement>(null);
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [activeEnvId, setActiveEnvId] = useState<string | null>(null);
  const [editingEnvId, setEditingEnvId] = useState<string | null>(null);
  const version = useMemo(() => browser.runtime.getManifest().version, []);

  useEffect(() => {
    void loadCollections().then(setCollections).catch(() => setNotice('Local storage is unavailable.'));
    void loadHistory().then(setHistory).catch(() => undefined);
    void loadEnvironments().then((state) => {
      setEnvironments(state.environments);
      setActiveEnvId(state.activeId);
    }).catch(() => undefined);
    void browser.storage.local.get(['uiTheme', 'keepHistory']).then(({ uiTheme, keepHistory: storedKeepHistory }) => {
      if (uiTheme === 'light' || uiTheme === 'dark' || uiTheme === 'system') setThemePreference(uiTheme);
      if (typeof storedKeepHistory === 'boolean') setKeepHistory(storedKeepHistory);
    }).catch(() => undefined);
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const changeThemePreference = (next: ThemePreference) => {
    setThemePreference(next);
    void browser.storage.local.set({ uiTheme: next }).catch(() => undefined);
  };

  const changeKeepHistory = (next: boolean) => {
    setKeepHistory(next);
    void browser.storage.local.set({ keepHistory: next }).catch(() => undefined);
  };

  const queryPairs = useMemo(() => {
    if (!request?.url) return [];
    try {
      return Array.from(new URL(request.url).searchParams.entries());
    } catch {
      return [];
    }
  }, [request?.url]);
  const visibleUrl = useMemo(
    () => displayUrl(request?.url ?? '', showSecrets || urlFocused),
    [request?.url, showSecrets, urlFocused],
  );

  const persistEnvironments = (nextEnvironments: Environment[], nextActiveId: string | null) => {
    const activeId = nextEnvironments.some((environment) => environment.id === nextActiveId) ? nextActiveId : null;
    setEnvironments(nextEnvironments);
    setActiveEnvId(activeId);
    void saveEnvironments({ environments: nextEnvironments, activeId }).catch(() => setNotice('Could not update local storage.'));
  };

  const activeEnvironment = environments.find((environment) => environment.id === activeEnvId);
  const editingEnvironment = environments.find((environment) => environment.id === editingEnvId) ?? activeEnvironment ?? environments[0];

  const updateEnvironment = (id: string, changes: Partial<Environment>) => {
    persistEnvironments(environments.map((environment) => (environment.id === id ? { ...environment, ...changes } : environment)), activeEnvId);
  };

  const updateVariable = (index: number, changes: Partial<EnvVariable>) => {
    if (!editingEnvironment) return;
    updateEnvironment(editingEnvironment.id, { variables: editingEnvironment.variables.map((variable, position) => (position === index ? { ...variable, ...changes } : variable)) });
  };

  const addEnvironment = () => {
    const environment = createEnvironment(`Environment ${environments.length + 1}`, [createVariable()]);
    persistEnvironments([...environments, environment], activeEnvId ?? environment.id);
    setEditingEnvId(environment.id);
  };

  const deleteEnvironment = (id: string) => {
    if (!window.confirm('Delete this environment?')) return;
    persistEnvironments(environments.filter((environment) => environment.id !== id), activeEnvId);
    setEditingEnvId(null);
  };

  const updateRequest = (changes: Partial<ApiRequest>) => {
    setRequest((current) => current ? { ...current, ...changes, updatedAt: Date.now() } : current);
  };

  const handleParse = () => {
    const result = parseCurl(rawCurl);
    setParseErrors(result.errors);
    setParseWarnings(result.warnings);
    if (!result.request) return;
    setRequest(result.request);
    setRequestCollapsed(false);
    setResponseCollapsed(false);
    setBodyFiles({});
    setBodyFile(null);
    setBodyView(null);
    setResponseData(null);
    setSendError('');
    setSendWarnings([]);
    setShowParser(false);
  };

  const updateQueryPair = (index: number, key: string, value: string) => {
    if (!request) return;
    try {
      const nextUrl = new URL(request.url);
      const pairs = Array.from(nextUrl.searchParams.entries());
      pairs[index] = [key, value];
      nextUrl.search = '';
      pairs.forEach(([pairKey, pairValue]) => nextUrl.searchParams.append(pairKey, pairValue));
      updateRequest({ url: nextUrl.toString() });
    } catch {
      setSendError('Enter a valid URL before editing query parameters.');
    }
  };

  const addQueryPair = () => {
    if (!request) return;
    try {
      const nextUrl = new URL(request.url);
      nextUrl.searchParams.append('', '');
      updateRequest({ url: nextUrl.toString() });
    } catch {
      setSendError('Enter a valid URL before adding query parameters.');
    }
  };

  const removeQueryPair = (index: number) => {
    if (!request) return;
    try {
      const nextUrl = new URL(request.url);
      const pairs = Array.from(nextUrl.searchParams.entries()).filter((_, rowIndex) => rowIndex !== index);
      nextUrl.search = '';
      pairs.forEach(([pairKey, pairValue]) => nextUrl.searchParams.append(pairKey, pairValue));
      updateRequest({ url: nextUrl.toString() });
    } catch {
      setSendError('Enter a valid URL before editing query parameters.');
    }
  };

  const updatePair = (field: 'headers' | 'cookies', index: number, key: 'name' | 'value', value: string) => {
    if (!request) return;
    const rows = [...request[field]];
    const row = rows[index];
    if (!row) return;
    rows[index] = { ...row, [key]: value };
    updateRequest({ [field]: rows });
  };

  const addPair = (field: 'headers' | 'cookies') => {
    if (!request) return;
    updateRequest({ [field]: [...request[field], { name: '', value: '' }] });
  };

  const updateFormField = (index: number, changes: Partial<FormField>) => {
    if (!request) return;
    const fields = [...(request.formFields ?? [])];
    const field = fields[index];
    if (!field) return;
    fields[index] = { ...field, ...changes };
    updateRequest({ formFields: fields });
  };

  const addFormField = () => {
    if (!request) return;
    updateRequest({
      formFields: [...(request.formFields ?? []), { id: crypto.randomUUID(), name: '', value: '', type: 'text' }],
    });
  };

  const removeFormField = (index: number) => {
    if (!request) return;
    const removed = request.formFields?.[index];
    if (removed) setBodyFiles((files) => {
      const { [removed.id]: _removed, ...remaining } = files;
      return remaining;
    });
    updateRequest({ formFields: (request.formFields ?? []).filter((_, position) => position !== index) });
  };

  const copyText = async (value: string, success: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(success);
    } catch {
      setNotice('Clipboard access is unavailable. Check your browser permissions.');
    }
  };

  const copyRequestBody = async () => {
    if (!request) return;
    try {
      await copyText(displayRequestBody(request), 'Request body copied.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not copy this request body.');
    }
  };

  const codeResult = useMemo(() => {
    if (!request) return { code: '', error: '' };
    try {
      return { code: generateRequestCode(request, codeLanguage), error: '' };
    } catch (error) {
      return { code: '', error: error instanceof Error ? error.message : 'Could not generate code.' };
    }
  }, [request, codeLanguage]);

  const removePair = (field: 'headers' | 'cookies', index: number) => {
    if (!request) return;
    updateRequest({ [field]: request[field].filter((_, rowIndex) => rowIndex !== index) });
  };

  const recordHistory = (sent: ApiRequest, status: number | null, elapsed: number | null) => {
    if (!keepHistory) return;
    setHistory((current) => {
      const { lastResponse: _last, examples: _examples, ...bare } = sent;
      const next = addHistoryEntry(current, { request: bare, status, elapsed, sentAt: Date.now() });
      void saveHistory(next).catch(() => undefined);
      return next;
    });
  };

  const handleSend = async () => {
    if (!request || sending) return;
    setSendError('');
    setSendWarnings([]);
    setResponseData(null);

    const { request: substituted, missing } = resolveRequest(request, activeEnvironment);
    const usesVariables = JSON.stringify(substituted) !== JSON.stringify(request);
    const graphqlResult = applyGraphql(substituted);
    if ('error' in graphqlResult) {
      setSendError(graphqlResult.error);
      return;
    }
    const resolvedRequest = graphqlResult.request;

    const blank = blankPathVariables(request.url, activeEnvironment);
    if (blank.length) {
      setSendError(`Set a value for ${blank.join(', ')} in the "${activeEnvironment?.name}" environment before sending.`);
      return;
    }

    let target: URL;
    try {
      target = new URL(resolvedRequest.url);
      if (!['http:', 'https:'].includes(target.protocol)) throw new Error();
    } catch {
      setSendError(missing.length
        ? `Undefined variable${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}. Choose or create an environment that defines ${missing.length === 1 ? 'it' : 'them'}.`
        : 'Enter a valid HTTP or HTTPS URL.');
      return;
    }

    let requestToSend = resolvedRequest;
    const preliminaryWarnings: string[] = [];
    if (missing.length) preliminaryWarnings.push(`Undefined variable${missing.length === 1 ? '' : 's'} left as-is: ${missing.join(', ')}.`);
    if (target.username || target.password) {
      const decode = (value: string) => {
        try { return decodeURIComponent(value); } catch { return value; }
      };
      const hasExplicitAuth = resolvedRequest.auth.type !== 'none';
      const auth = hasExplicitAuth ? resolvedRequest.auth : {
        type: 'basic' as const,
        token: '',
        username: decode(target.username),
        password: decode(target.password),
      };
      if (hasExplicitAuth) preliminaryWarnings.push('Credentials embedded in the URL were removed; the configured auth was used.');
      target.username = '';
      target.password = '';
      requestToSend = { ...resolvedRequest, url: target.toString(), auth };
      // Never write resolved variable values (possibly secrets) back into the saved request.
      if (!usesVariables) updateRequest({ url: requestToSend.url, auth });
    }

    setSending(true);
    const permission = await browser.permissions.request({ origins: [`${target.protocol}//${target.hostname}/*`] }).catch(() => false);
    if (!permission) {
      setSendError(`Allow access to ${target.host} in Chrome to send this request.`);
      setSending(false);
      return;
    }

    const warnings = [...preliminaryWarnings];
    const headers = new Headers();
    const forbidden = new Set(['cookie', 'host', 'origin', 'content-length', 'connection', 'transfer-encoding', 'referer', 'accept-encoding', 'user-agent']);

    requestToSend.headers.forEach(({ name, value }) => {
      const normalized = name.toLowerCase();
      if (forbidden.has(normalized) || normalized.startsWith('sec-') || normalized.startsWith('proxy-')) {
        warnings.push(`${name} is controlled by the browser and was not sent.`);
      } else if (name.trim()) {
        try {
          headers.append(name, value);
        } catch {
          warnings.push(`${name} is not a valid request header and was skipped.`);
        }
      }
    });

    if (requestToSend.cookies.length) warnings.push('Pasted cookies are shown and saved, but Chrome Fetch cannot replay a manual Cookie header.');
    const hasRequestBody = Boolean(requestToSend.body || requestToSend.formFields?.length || (requestToSend.bodyMode === 'binary' && bodyFile));
    if (['GET', 'HEAD'].includes(requestToSend.method.toUpperCase()) && hasRequestBody) warnings.push(`${requestToSend.method.toUpperCase()} requests cannot send a body; it was omitted.`);
    try {
      if (requestToSend.auth.type === 'bearer' && requestToSend.auth.token) headers.set('Authorization', `Bearer ${requestToSend.auth.token}`);
      if (requestToSend.auth.type === 'basic' && (requestToSend.auth.username || requestToSend.auth.password)) {
        headers.set('Authorization', basicAuthorization(requestToSend.auth.username, requestToSend.auth.password));
      }
    } catch {
      setSendError('Authorization values contain characters that cannot be sent in an HTTP header.');
      setSendWarnings(warnings);
      setSending(false);
      return;
    }

    let requestBody: BodyInit | undefined;
    if (requestToSend.bodyMode === 'form-data') {
      const formData = new FormData();
      for (const field of requestToSend.formFields ?? []) {
        if (field.type === 'file') {
          const file = bodyFiles[field.id];
          if (!file) {
            setSendError(`Select the file for multipart field "${field.name}" before sending.`);
            setSendWarnings(warnings);
            setSending(false);
            return;
          }
          formData.append(field.name, file, file.name);
        } else {
          formData.append(field.name, field.value);
        }
      }
      headers.delete('Content-Type');
      requestBody = formData;
    } else if (requestToSend.bodyMode === 'binary') {
      if (!bodyFile) {
        setSendError('Choose a file for the binary request body before sending.');
        setSendWarnings(warnings);
        setSending(false);
        return;
      }
      requestBody = bodyFile;
      if (!headers.has('Content-Type') && bodyFile.type) headers.set('Content-Type', bodyFile.type);
    } else if (requestToSend.bodyMode === 'urlencoded' && requestToSend.formFields) {
      const form = new URLSearchParams();
      requestToSend.formFields.forEach(({ name, value }) => form.append(name, value));
      requestBody = form;
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/x-www-form-urlencoded');
    } else if (requestToSend.body) {
      requestBody = requestToSend.body;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    const startedAt = performance.now();

    try {
      const response = await fetch(target, {
        method: requestToSend.method,
        headers,
        body: ['GET', 'HEAD'].includes(requestToSend.method.toUpperCase()) ? undefined : requestBody,
        credentials: includeBrowserCookies ? 'include' : 'omit',
        signal: controller.signal,
      });
      const body = await readBody(response);
      const elapsed = Math.round(performance.now() - startedAt);
      setResponseData({
        status: response.status,
        statusText: response.statusText,
        elapsed,
        headers: Array.from(response.headers.entries()).map(([name, value]) => ({ name, value })),
        body: body.text,
        truncated: body.truncated,
      });
      setResponseCollapsed(false);
      setResponseTab('Body');
      setSendWarnings(warnings);
      recordHistory(usesVariables ? request : requestToSend, response.status, elapsed);
    } catch (error) {
      setSendError(error instanceof DOMException && error.name === 'AbortError'
        ? 'Request timed out after 30 seconds.'
        : 'Request failed. Check the URL, host permission, network, or browser policy.');
      setSendWarnings(warnings);
      recordHistory(usesVariables ? request : requestToSend, null, null);
    } finally {
      window.clearTimeout(timeout);
      setSending(false);
    }
  };

  const handleSave = async () => {
    if (!request) return;
    const trimmedName = collectionName.trim() || 'My collection';
    const next = [...collections];
    let collection = next.find((item) => item.name.toLowerCase() === trimmedName.toLowerCase());
    if (!collection) {
      collection = { id: createCollectionId(), name: trimmedName, requests: [] };
      next.push(collection);
    }
    const savedRequest: ApiRequest = { ...request, name: request.name.trim() || 'Untitled request', updatedAt: Date.now() };
    // Persist the latest response alongside the request, replacing the previous one; keep the old one if nothing was sent.
    if (responseData) savedRequest.lastResponse = toStoredResponse(responseData, 'Latest response');
    collection.requests = [savedRequest, ...collection.requests.filter((item) => item.id !== savedRequest.id)];
    setCollections(next);
    setRequest(savedRequest);
    try {
      await saveCollections(next);
      setNotice(responseData ? 'Request and response saved locally.' : 'Request saved locally.');
    } catch {
      setNotice('Could not save. Local storage may be full.');
    }
  };

  const handleDelete = async (id: string) => {
    const next = collections
      .map((collection) => ({ ...collection, requests: collection.requests.filter((item) => item.id !== id) }))
      .filter((collection) => collection.requests.length > 0);
    setCollections(next);
    await saveCollections(next).catch(() => setNotice('Could not update local storage.'));
  };

  const handleClear = async () => {
    if (!window.confirm('Delete every saved collection from this device?')) return;
    setCollections([]);
    await saveCollections([]).then(() => setNotice('All saved collections were deleted.'))
      .catch(() => setNotice('Could not clear local storage.'));
  };

  const handleClearHistory = async () => {
    setHistory([]);
    await saveHistory([]).then(() => setNotice('Request history cleared.'))
      .catch(() => setNotice('Could not clear history.'));
  };

  const handleExport = () => {
    if (collections.length === 0) return;
    const blob = new Blob([exportCollections(collections, includeSecrets)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'apivu-collection.json';
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice(includeSecrets ? 'Exported with secrets.' : 'Exported with secrets redacted.');
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    let json: unknown;
    try {
      json = parseImportText(await file.text());
    } catch {
      setNotice('Could not read this file as JSON or YAML.');
      return;
    }

    if (typeof json === 'object' && json !== null && 'format' in json && json.format === 'apivu-collection') {
      try {
        const imported = parseApiVuCollections(json);
        const next = imported.reduce(mergeImportedCollection, collections);
        const requestCount = imported.reduce((total, collection) => total + collection.requests.length, 0);
        if (requestCount === 0) {
          setNotice('No requests found in this apiVU export.');
          return;
        }
        await saveCollections(next);
        setCollections(next);
        setView('collections');
        setNotice(`Imported ${requestCount} request${requestCount === 1 ? '' : 's'} from ${imported.length} apiVU collection${imported.length === 1 ? '' : 's'}.`);
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Could not import this apiVU collection.');
      }
      return;
    }

    if (isPostmanEnvironment(json)) {
      const environment = parsePostmanEnvironment(json);
      if (environment.variables.length === 0) {
        setNotice('No variables found in this environment.');
        return;
      }
      const next = mergeImportedEnvironment(environments, environment);
      const target = next.find((item) => item.name.toLowerCase() === environment.name.toLowerCase());
      persistEnvironments(next, activeEnvId ?? target?.id ?? null);
      setEditingEnvId(target?.id ?? null);
      setView('environments');
      const count = environment.variables.length;
      setNotice(`Imported ${count} variable${count === 1 ? '' : 's'} into environment "${environment.name}".`);
      return;
    }

    const fromSpec = isOpenApi(json);
    let parsed: ReturnType<typeof parsePostman>;
    try {
      parsed = fromSpec ? parseOpenApi(json) : parsePostman(json);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not import this file.';
      setNotice(fromSpec ? message : `${message} Postman environments, OpenAPI specs and apiVU exports are also supported.`);
      return;
    }
    const { collection, skipped, variables } = parsed;
    if (collection.requests.length === 0) {
      setNotice(`No requests found in this ${fromSpec ? 'API spec' : 'collection'}.`);
      return;
    }
    const next = mergeImportedCollection(collections, collection);
    try {
      await saveCollections(next);
    } catch {
      setNotice('Could not update local storage.');
      return;
    }
    setCollections(next);
    let envNote = '';
    if (variables.length > 0) {
      const environment = createEnvironment(`${collection.name} variables`, variables);
      const merged = mergeImportedEnvironment(environments, environment, { keepExisting: fromSpec });
      const target = merged.find((item) => item.name.toLowerCase() === environment.name.toLowerCase());
      persistEnvironments(merged, activeEnvId ?? target?.id ?? null);
      envNote = ` ${variables.length} ${fromSpec ? '' : 'collection '}variable${variables.length === 1 ? '' : 's'} saved as environment "${environment.name}".`;
      if (fromSpec) {
        if (activeEnvId && activeEnvId !== target?.id) envNote += ' Select it before sending.';
        const baseUrl = target?.variables.find((variable) => variable.key === 'baseUrl')?.value ?? '';
        if (!/^https?:\/\//i.test(baseUrl)) envNote += ' The spec has no full server URL, so set baseUrl there first.';
      }
    }
    const count = collection.requests.length;
    setNotice(`Imported ${count} request${count === 1 ? '' : 's'} into "${collection.name}"${skipped.length ? ` (${skipped.length} ${fromSpec ? 'to check' : 'skipped'}: ${skipped.slice(0, 3).join('; ')}${skipped.length > 3 ? '; …' : ''})` : ''}.${envNote}`);
  };

  const importControls = (
    <>
      <input ref={importInput} type="file" accept=".json,.yaml,.yml,application/json" hidden onChange={(event) => void handleImportFile(event)} />
      <button className="button button-secondary" type="button" onClick={() => importInput.current?.click()}><Upload size={15} /> Import</button>
    </>
  );

  const openRequest = (savedRequest: ApiRequest, parentName?: string) => {
    setRequest(savedRequest);
    setRequestCollapsed(false);
    setResponseCollapsed(false);
    setBodyFiles({});
    setBodyFile(null);
    setBodyView(null);
    if (parentName) setCollectionName(parentName);
    setRawCurl(savedRequest.sourceCurl);
    setParseErrors([]);
    setParseWarnings([]);
    setSendWarnings([]);
    setSendError('');
    setResponseData(savedRequest.lastResponse ? toResponseView(savedRequest.lastResponse) : null);
    setExampleView('');
    setShowParser(false);
    setView('requests');
  };

  const startNew = () => {
    setShowParser(true);
    setParseErrors([]);
    setView('requests');
  };

  const effectiveBodyView = bodyView ?? (isJsonDocument(request?.body ?? '') ? 'json' : 'raw');
  // The editor owns its text while editing; this seed is only recomputed when a request loads or the JSON view is (re)entered,
  // so reformatting never fights the cursor.
  const bodySeed = useMemo(
    () => prettyJson(request?.body ?? ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [request?.id, effectiveBodyView],
  );
  const graphqlVariablesSeed = useMemo(
    () => prettyJson(request?.graphql?.variables ?? ''),
    // Keep the editor's seed stable while typing, and refresh it when another request is loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [request?.id],
  );
  const selectedExample = request?.examples?.find((example) => example.id === exampleView);
  const shownResponse = useMemo<ResponseView | null>(() => (selectedExample ? toResponseView(selectedExample) : responseData), [selectedExample, responseData]);
  const hasStoredResponses = Boolean(request?.lastResponse) || (request?.examples?.length ?? 0) > 0;
  const lookupVar = (name: string) => lookupVariable(activeEnvironment, name);

  const responseIsJson = useMemo(
    () => Boolean(shownResponse && !shownResponse.truncated && new TextEncoder().encode(shownResponse.body).byteLength <= MAX_JSON_EDITOR_BYTES && isJsonDocument(shownResponse.body)),
    [shownResponse],
  );

  const prettyBody = useMemo(() => {
    if (!shownResponse?.body) return '';
    try {
      return JSON.stringify(JSON.parse(shownResponse.body), null, 2);
    } catch {
      return shownResponse.body;
    }
  }, [shownResponse?.body]);

  const copyResponseBody = async () => {
    if (!shownResponse) return;
    await copyText(responseMode === 'Pretty' && responseIsJson ? prettyBody : shownResponse.body, 'Response body copied.');
  };

  const savedCount = collections.reduce((total, collection) => total + collection.requests.length, 0);
  const filteredCollections = useMemo(() => {
    const query = collectionSearch.trim().toLowerCase();
    return collections.map((collection) => {
      if (!query || collection.name.toLowerCase().includes(query)) return { ...collection, visibleRequests: collection.requests };
      const visibleRequests = collection.requests.filter((savedRequest) => [
        savedRequest.name,
        savedRequest.method,
        savedRequest.url,
        savedRequest.body,
        savedRequest.graphql?.query ?? '',
        savedRequest.graphql?.variables ?? '',
        ...savedRequest.headers.flatMap(({ name, value }) => [name, value]),
        ...savedRequest.cookies.flatMap(({ name, value }) => [name, value]),
        ...(savedRequest.formFields ?? []).flatMap(({ name, value, fileName }) => [name, value, fileName ?? '']),
      ].join('\n').toLowerCase().includes(query));
      return { ...collection, visibleRequests };
    }).filter((collection) => collection.visibleRequests.length > 0);
  }, [collections, collectionSearch]);
  const searchIsActive = Boolean(collectionSearch.trim());
  const toggleCollection = (id: string) => {
    setExpandedCollectionIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const revealButton = (label: string) => (
    <button className="text-button" type="button" onClick={() => setShowSecrets((visible) => !visible)}>
      {showSecrets ? <EyeOff size={14} /> : <Eye size={14} />}{showSecrets ? `Hide ${label}` : `Reveal ${label}`}
    </button>
  );

  const renderRequests = () => (
    <>
      <div className="page-heading request-heading">
        <div className="request-title">
          <p className="eyebrow">Request builder</p>
          {showParser || !request ? <h1>Start with cURL</h1> : (
            <>
              <h1><InlineEdit className="inline-edit-title" label="Request name" placeholder="Untitled request" value={request.name} onChange={(name) => updateRequest({ name })} /></h1>
              <InlineEdit className="inline-edit-sub" label="Collection" placeholder="My collection" value={collectionName} list="collection-options" icon={<FolderOpen size={14} aria-hidden="true" />} onChange={setCollectionName} />
              <datalist id="collection-options">{collections.map((collection) => <option key={collection.id} value={collection.name} />)}</datalist>
            </>
          )}
        </div>
        {!showParser && request && (
          <div className="heading-actions">
            <button className="button button-secondary" type="button" onClick={startNew}><Plus size={15} /> Create New</button>
            <button className="button button-secondary" type="button" onClick={() => setShowCode(true)} title="Generate request code"><Code2 size={15} /> Generate code</button>
            <button className="button button-primary" type="button" onClick={() => void handleSave()} title="Save request locally"><Save size={15} /> Save</button>
          </div>
        )}
        {showParser && request && <button className="button button-ghost" type="button" onClick={() => setShowParser(false)}>Back to request</button>}
      </div>

      {(showParser || !request) && (
        <section className="card import-card">
          <label className="field-label" htmlFor="curl-input">Paste cURL</label>
          <textarea
            id="curl-input"
            className="input code-text curl-input"
            value={rawCurl}
            onChange={(event) => setRawCurl(event.target.value)}
            onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') handleParse(); }}
            placeholder={'curl \'https://api.example.com/v1/users?active=true\' \\\n  -H \'Authorization: Bearer your-token\' \\\n  -H \'Content-Type: application/json\' \\\n  -d \'{"name":"Ada"}\''}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          <div className="import-footer">
            <span className="caption">Parsed on this device. Nothing is uploaded. <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd> to create.</span>
            <div className="inline-actions">
              <WarningsBadge warnings={parseWarnings} />
              <button className="button button-primary" type="button" onClick={handleParse} disabled={!rawCurl.trim()}>Create request</button>
            </div>
          </div>
          {parseErrors.map((error) => <p className="inline-error" role="alert" key={error}><AlertTriangle size={14} />{error}</p>)}
        </section>
      )}

      {request && !showParser && (
        <>
          <section className="card request-card" aria-label="Request">
          <div className="request-head">
            <button className="panel-toggle" type="button" aria-expanded={!requestCollapsed} onClick={() => setRequestCollapsed((collapsed) => !collapsed)}>
              {requestCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}<span className="section-title">Request</span>
            </button>
            <label className="env-bar"><Layers size={14} aria-hidden="true" /><span>Environment</span>
            <select className="input select env-select" value={activeEnvId ?? ''} onChange={(event) => persistEnvironments(environments, event.target.value || null)} aria-label="Active environment">
              <option value="">No environment</option>
              {environments.map((environment) => <option key={environment.id} value={environment.id}>{environment.name}</option>)}
            </select>
          </label>
          </div>
          {!requestCollapsed && <>
          <div className="request-main">
          <div className="url-row">
            <div className="url-field">
              <select className={`method-select ${methodClass(request.method)}`} value={request.method} onChange={(event) => updateRequest({ method: event.target.value })} aria-label="HTTP method">
                {methods.map((method) => <option key={method}>{method}</option>)}
              </select>
              <VarInput lookup={lookupVar} reveal={showSecrets} className="url-input" value={visibleUrl} onFocus={() => setUrlFocused(true)} onBlur={() => setUrlFocused(false)} onChange={(event) => updateRequest({ url: event.target.value })} aria-label="Request URL" placeholder="https://api.example.com/path" spellCheck={false} />
              <WarningsBadge warnings={[...parseWarnings, ...sendWarnings]} />
            </div>
            <button className="button button-primary button-lg send-button" type="button" onClick={() => void handleSend()} disabled={sending}>
              {sending ? <><span className="spinner" /> Sending</> : <><Send size={16} /> Send</>}
            </button>
          </div>
          <p className="caption url-caption">Chrome asks for access to this host only, the first time you send to it.</p>
          {sendError && <p className="inline-error" role="alert"><AlertTriangle size={14} />{sendError}</p>}
          </div>

          <nav className="tab-list" aria-label="Request settings" role="tablist">
            {tabs.map((tab) => (
              <button key={tab} type="button" role="tab" aria-selected={activeTab === tab} className="tab" onClick={() => setActiveTab(tab)}>
                {tab}
                {tab === 'Headers' && request.headers.length > 0 && <span className="count-badge">{request.headers.length}</span>}
                {tab === 'Params' && queryPairs.length > 0 && <span className="count-badge">{queryPairs.length}</span>}
                {tab === 'Cookies' && request.cookies.length > 0 && <span className="count-badge">{request.cookies.length}</span>}
              </button>
            ))}
          </nav>

          <div className="tab-panel" role="tabpanel" aria-label={activeTab}>
            {activeTab === 'Params' && (
              <>
                {queryPairs.length > 0 && <div className="pair-heading"><span>Key</span><span>Value</span><span /></div>}
                {queryPairs.map(([key, value], index) => (
                  <div className="pair-row" key={`${index}-${key}`}>
                    <VarInput lookup={lookupVar} reveal={showSecrets} className="input" value={key} aria-label={`Parameter ${index + 1} key`} placeholder="key" onChange={(event) => updateQueryPair(index, event.target.value, value)} />
                    <VarInput lookup={lookupVar} reveal={showSecrets} className="input" type={showSecrets || !secretField.test(key) ? 'text' : 'password'} value={value} aria-label={`Parameter ${index + 1} value`} placeholder="value" onChange={(event) => updateQueryPair(index, key, event.target.value)} />
                    <button className="icon-button" type="button" title="Remove parameter" aria-label={`Remove parameter ${index + 1}`} onClick={() => removeQueryPair(index)}><X size={15} /></button>
                  </div>
                ))}
                {queryPairs.length === 0 && <p className="empty-note">No query parameters.</p>}
                <div className="panel-actions">
                  <button className="text-button" type="button" onClick={addQueryPair}><Plus size={14} /> Add parameter</button>
                  {queryPairs.some(([key]) => secretField.test(key)) && revealButton('secret values')}
                </div>
              </>
            )}
            {activeTab === 'Headers' && (
              <>
                {request.headers.length > 0 && <div className="pair-heading"><span>Header</span><span>Value</span><span /></div>}
                {request.headers.map((header, index) => (
                  <div className="pair-row" key={index}>
                    <VarInput lookup={lookupVar} reveal={showSecrets} className="input" value={header.name} aria-label={`Header ${index + 1} name`} placeholder="Header name" onChange={(event) => updatePair('headers', index, 'name', event.target.value)} />
                    <VarInput lookup={lookupVar} reveal={showSecrets} className="input" value={header.value} aria-label={`Header ${index + 1} value`} placeholder="Value" onChange={(event) => updatePair('headers', index, 'value', event.target.value)} />
                    <button className="icon-button" type="button" title="Remove header" aria-label={`Remove header ${index + 1}`} onClick={() => removePair('headers', index)}><X size={15} /></button>
                  </div>
                ))}
                {request.headers.length === 0 && <p className="empty-note">No headers added.</p>}
                <div className="panel-actions"><button className="text-button" type="button" onClick={() => addPair('headers')}><Plus size={14} /> Add header</button></div>
              </>
            )}
            {activeTab === 'Auth' && (
              <div className="form-stack">
                <label className="field-label" htmlFor="auth-type">Auth type</label>
                <select id="auth-type" className="input select" value={request.auth.type} onChange={(event) => updateRequest({ auth: { ...request.auth, type: event.target.value as ApiRequest['auth']['type'] } })}>
                  <option value="none">No auth</option><option value="bearer">Bearer token</option><option value="basic">Basic auth</option>
                </select>
                {request.auth.type === 'bearer' && <label className="field-label" htmlFor="bearer-token">Token<VarInput lookup={lookupVar} reveal={showSecrets} id="bearer-token" className="input" type={showSecrets ? 'text' : 'password'} autoComplete="off" value={request.auth.token} onChange={(event) => updateRequest({ auth: { ...request.auth, token: event.target.value } })} placeholder="Paste token" /></label>}
                {request.auth.type === 'basic' && <>
                  <label className="field-label" htmlFor="basic-user">Username<VarInput lookup={lookupVar} reveal={showSecrets} id="basic-user" className="input" autoComplete="off" value={request.auth.username} onChange={(event) => updateRequest({ auth: { ...request.auth, username: event.target.value } })} placeholder="Username" /></label>
                  <label className="field-label" htmlFor="basic-password">Password<VarInput lookup={lookupVar} reveal={showSecrets} id="basic-password" className="input" type={showSecrets ? 'text' : 'password'} autoComplete="new-password" value={request.auth.password} onChange={(event) => updateRequest({ auth: { ...request.auth, password: event.target.value } })} placeholder="Password" /></label>
                </>}
                {request.auth.type !== 'none' && <div>{revealButton('secrets')}</div>}
              </div>
            )}
            {activeTab === 'Cookies' && (
              <>
                <div className="callout callout-warning"><AlertTriangle size={15} /><p>Chrome blocks manually setting the Cookie header. Values are saved for reference, not replayed.</p></div>
                {request.cookies.length > 0 && <div className="pair-heading"><span>Cookie</span><span>Value</span><span /></div>}
                {request.cookies.map((cookie, index) => (
                  <div className="pair-row" key={index}>
                    <input className="input" value={cookie.name} aria-label={`Cookie ${index + 1} name`} placeholder="Name" onChange={(event) => updatePair('cookies', index, 'name', event.target.value)} />
                    <input className="input" value={cookie.value} type={showSecrets ? 'text' : 'password'} aria-label={`Cookie ${index + 1} value`} placeholder="Value" onChange={(event) => updatePair('cookies', index, 'value', event.target.value)} />
                    <button className="icon-button" type="button" title="Remove cookie" aria-label={`Remove cookie ${index + 1}`} onClick={() => removePair('cookies', index)}><X size={15} /></button>
                  </div>
                ))}
                {request.cookies.length === 0 && <p className="empty-note">No pasted cookies.</p>}
                <div className="panel-actions">
                  <button className="text-button" type="button" onClick={() => addPair('cookies')}><Plus size={14} /> Add cookie</button>
                  {request.cookies.length > 0 && revealButton('cookie values')}
                </div>
                <label className="check-row"><input type="checkbox" checked={includeBrowserCookies} onChange={(event) => setIncludeBrowserCookies(event.target.checked)} /><span>Include browser-managed cookies for this host</span></label>
              </>
            )}
            {activeTab === 'Body' && (
              <>
                <div className="body-heading">
                  <select
                    className="input select body-type-select"
                    aria-label="Body type"
                    value={request.bodyMode ?? 'raw'}
                    onChange={(event) => {
                      const bodyMode = event.target.value as NonNullable<ApiRequest['bodyMode']>;
                      const fieldsFromBody = () => Array.from(new URLSearchParams(request.body), ([name, value]) => ({
                        id: crypto.randomUUID(),
                        name,
                        value,
                        type: 'text' as const,
                      }));
                      let nextFormFields = request.formFields;
                      if (bodyMode === 'form-data' && request.bodyMode === 'raw' && request.body) {
                        const contentType = request.headers.find(({ name }) => name.toLowerCase() === 'content-type')?.value ?? '';
                        const isMultipart = /multipart\/form-data/i.test(contentType)
                          || /content-disposition\s*:/i.test(request.body);
                        if (isMultipart) {
                          const parsed = parseMultipartBody(request.body, contentType);
                          if (!parsed) {
                            setNotice('Could not parse multipart body. Check its boundary and Content-Disposition headers.');
                            return;
                          }
                          nextFormFields = parsed.map(({ field }) => field);
                          const recoveredFiles = Object.fromEntries(parsed
                            .filter(({ field }) => field.type === 'file')
                            .map(({ field, content, contentType: fileType }) => [
                              field.id,
                              new File([content], field.fileName ?? field.name, { type: fileType || 'application/octet-stream' }),
                            ]));
                          setBodyFiles(recoveredFiles);
                        }
                      }
                      const body = bodyMode === 'raw' && (request.bodyMode === 'urlencoded' || request.bodyMode === 'form-data')
                        ? displayRequestBody(request)
                        : bodyMode === 'form-data' && nextFormFields !== request.formFields
                          ? ''
                          : request.body;
                      const formFields = bodyMode === 'urlencoded'
                        ? (request.formFields ?? fieldsFromBody()).map((field) => ({ ...field, type: 'text' as const, fileName: undefined }))
                        : nextFormFields ?? [];
                      if (bodyMode !== 'form-data') setBodyFiles({});
                      if (bodyMode !== 'binary') setBodyFile(null);
                      updateRequest({
                        bodyMode,
                        body,
                        ...(['form-data', 'urlencoded'].includes(bodyMode) ? { formFields } : {}),
                        ...(bodyMode === 'graphql' && !request.graphql ? { graphql: createGraphqlBody() } : {}),
                        ...(bodyMode === 'graphql' && request.method === 'GET' ? { method: 'POST' } : {}),
                      });
                    }}
                  >
                    <option value="raw">Raw</option>
                    <option value="graphql">GraphQL</option>
                    <option value="form-data">Form-data</option>
                    <option value="urlencoded">x-www-form-urlencoded</option>
                    <option value="binary">Binary</option>
                  </select>
                  {request.bodyMode === 'raw' || !request.bodyMode
                    ? <SegmentedControl label="Body format" value={effectiveBodyView} options={[{ value: 'json', label: 'JSON' }, { value: 'raw', label: 'Raw' }]} onChange={setBodyView} />
                    : null}
                  <button className="icon-button body-copy-button" type="button" title="Copy request body" aria-label="Copy request body" onClick={() => void copyRequestBody()}><Copy size={16} /></button>
                </div>
                {request.bodyMode === 'graphql' ? (
                  <div className="graphql-fields">
                    <label className="field-label" htmlFor="graphql-query">Query
                      <textarea id="graphql-query" className="input code-text body-input graphql-query" value={request.graphql?.query ?? ''} onChange={(event) => updateRequest({ graphql: { ...createGraphqlBody(), ...request.graphql, query: event.target.value } })} placeholder={'query GetUser($id: ID!) {\n  user(id: $id) {\n    name\n  }\n}'} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
                    </label>
                    <div className="field-label"><span>Variables (JSON)</span>
                      <JsonEditor className="json-field graphql-variable-editor" aria-label="GraphQL variables JSON" value={graphqlVariablesSeed} theme={editorThemes[theme]} height={isTabView ? 220 : 160} mode="code" indentation={2} onChange={(_value, rawText) => updateRequest({ graphql: { ...createGraphqlBody(), ...request.graphql, variables: rawText } })} />
                    </div>
                    <p className="caption">Sent as a JSON body with <code>query</code> and <code>variables</code> (switching to GraphQL changes GET to POST). Use <code>{'{{variables}}'}</code> from your environment in either field.</p>
                  </div>
                ) : request.bodyMode === 'form-data' || request.bodyMode === 'urlencoded' ? (
                  <div className="form-fields">
                    {(request.formFields ?? []).map((field, index) => (
                      <div className={`form-field-row ${request.bodyMode === 'urlencoded' ? 'is-urlencoded' : ''}`} key={field.id}>
                        <input className="input" value={field.name} aria-label={`Form field ${index + 1} name`} placeholder="Key" onChange={(event) => updateFormField(index, { name: event.target.value })} />
                        {request.bodyMode === 'form-data' && (
                          <select
                            className="input select form-field-type"
                            aria-label={`Form field ${index + 1} type`}
                            value={field.type}
                            onChange={(event) => {
                              setBodyFiles((files) => {
                                const { [field.id]: _removed, ...remaining } = files;
                                return remaining;
                              });
                              updateFormField(index, { type: event.target.value as FormField['type'], value: '', fileName: undefined });
                            }}
                          >
                            <option value="text">Text</option><option value="file">File</option>
                          </select>
                        )}
                        {field.type === 'file'
                          ? <div className="form-file-control">
                              <input
                                className="input file-input"
                                type="file"
                                id={`apivu-file-${index + 1}`}
                                aria-label={`Form field ${index + 1} file`}
                                onChange={(event) => {
                                  const file = event.target.files?.[0];
                                  if (!file) return;
                                  setBodyFiles((files) => ({ ...files, [field.id]: file }));
                                  updateFormField(index, { fileName: file.name });
                                }}
                              />
                              <span className="caption">{bodyFiles[field.id] ? `Selected: ${bodyFiles[field.id]!.name}` : field.fileName ? `Select ${field.fileName} again` : 'No file selected'}</span>
                            </div>
                          : <input className="input" value={field.value} aria-label={`Form field ${index + 1} value`} placeholder="Value" onChange={(event) => updateFormField(index, { value: event.target.value })} />}
                        <button className="icon-button" type="button" title="Remove form field" aria-label={`Remove form field ${index + 1}`} onClick={() => removeFormField(index)}><X size={15} /></button>
                      </div>
                    ))}
                    {(request.formFields ?? []).length === 0 && <p className="empty-note">No form fields added.</p>}
                    <button className="text-button" type="button" onClick={addFormField}><Plus size={14} /> Add field</button>
                    {request.bodyMode === 'form-data' && <p className="caption">Multipart file contents stay in memory and must be selected again when reopening a saved request. The browser adds the multipart boundary automatically.</p>}
                  </div>
                ) : request.bodyMode === 'binary' ? (
                  <div className="binary-field">
                    <label className="field-label" htmlFor="apivu-binary-file">Request file</label>
                    <input className="input file-input" id="apivu-binary-file" type="file" onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      setBodyFile(file);
                      updateRequest({ bodyFileName: file?.name });
                    }} />
                    <p className="caption">Binary file contents stay in memory and must be selected again when reopening a saved request{request.bodyFileName ? ` (${request.bodyFileName} was previously selected)` : ''}.</p>
                  </div>
                ) : effectiveBodyView === 'json'
                  ? <JsonEditor className="json-field" value={bodySeed} theme={editorThemes[theme]} height={isTabView ? 420 : 300} mode={bodyEditorMode} onModeChange={setBodyEditorMode} indentation={2} onChange={(_value, rawText) => { setBodyView('json'); updateRequest({ body: rawText }); }} />
                  : <textarea className="input code-text body-input" value={request.body} onChange={(event) => updateRequest({ body: event.target.value })} placeholder="Request body" spellCheck={false} />}
              </>
            )}
          </div>
          </>}
          </section>

          {(shownResponse || hasStoredResponses) && (
            <section className="card response-card" aria-label="Response">
              <div className="response-meta">
                <button className="panel-toggle" type="button" aria-expanded={!responseCollapsed} onClick={() => setResponseCollapsed((collapsed) => !collapsed)}>
                  {responseCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}<span className="section-title">Response</span>
                </button>
                {shownResponse && <>
                <span className={`status-pill ${shownResponse.status < 300 ? 'is-success' : shownResponse.status < 400 ? 'is-info' : 'is-error'}`}>
                  {shownResponse.status < 400 ? <Check size={13} /> : <AlertTriangle size={13} />}{shownResponse.status} {shownResponse.statusText}
                </span>
                {shownResponse.elapsed !== null && <span className="caption">{shownResponse.elapsed} ms</span>}
                <span className="caption">{formatBytes(shownResponse.body)}{shownResponse.truncated ? ' (truncated)' : ''}</span>
                </>}
            {hasStoredResponses && (
            <label className="response-picker"><span>Saved response</span>
              <select className="input select" value={selectedExample ? selectedExample.id : ''} onChange={(event) => setExampleView(event.target.value)} aria-label="Saved response to view">
                <option value="">{responseData ? 'Latest response' : 'No response shown'}</option>
                {(request.examples ?? []).map((example) => <option key={example.id} value={example.id}>Example: {example.name}</option>)}
              </select>
            </label>
            )}
              </div>
              {!responseCollapsed && <>
              {shownResponse && <>
              <div className="response-toolbar">
                <nav className="tab-list tab-list-compact" role="tablist" aria-label="Response">
                  <button type="button" role="tab" className="tab" aria-selected={responseTab === 'Body'} onClick={() => setResponseTab('Body')}>Body</button>
                  <button type="button" role="tab" className="tab" aria-selected={responseTab === 'Headers'} onClick={() => setResponseTab('Headers')}>Headers<span className="count-badge">{shownResponse.headers.length}</span></button>
                </nav>
                {responseTab === 'Body' && <>
                  <SegmentedControl label="Response format" value={responseMode} options={[{ value: 'Pretty', label: 'Pretty' }, { value: 'Raw', label: 'Raw' }]} onChange={setResponseMode} />
                  <button className="icon-button" type="button" title="Copy response body" aria-label="Copy response body" onClick={() => void copyResponseBody()}><Copy size={16} /></button>
                </>}
              </div>
              {responseTab === 'Body' && (responseMode === 'Pretty' && responseIsJson
                ? <JsonEditor className="json-field" value={prettyBody} theme={editorThemes[theme]} height={isTabView ? 460 : 340} mode={responseEditorMode} onModeChange={setResponseEditorMode} indentation={2} readOnly />
                : <pre className="response-body code-text">{shownResponse.truncated ? `${responseMode === 'Pretty' ? prettyBody : shownResponse.body}\n\n[Response truncated at 1 MB]` : (responseMode === 'Pretty' ? prettyBody : shownResponse.body) || 'Empty response body'}</pre>)}
              {responseTab === 'Headers' && (
                <div className="response-headers">
                  {shownResponse.headers.length === 0 && <p className="empty-note">No response headers.</p>}
                  {shownResponse.headers.map((header) => <div className="response-header" key={header.name}><span>{header.name}</span><code>{header.value}</code></div>)}
                </div>
              )}
              </>}
              </>}
            </section>
          )}
        </>
      )}
    </>
  );

  const renderCollections = () => (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1>Collections</h1>
        </div>
        <div className="heading-actions">
          {importControls}
          <button className="button button-secondary" type="button" onClick={handleExport} disabled={collections.length === 0}><Download size={15} /> Export JSON</button>
        </div>
      </div>
      {collections.length === 0 ? (
        <EmptyState icon={<Folder size={20} />} title="No saved requests yet">Build a request, give it a name and collection, then press Save, or import a Postman collection or OpenAPI spec. It stays on this device.</EmptyState>
      ) : (
        <>
          <label className="collection-search">
            <span className="sr-only">Search collections and requests</span>
            <Search size={16} aria-hidden="true" />
            <input className="input" type="search" value={collectionSearch} onChange={(event) => setCollectionSearch(event.target.value)} placeholder="Search collections by name, request name, URL..." />
          </label>
          {filteredCollections.map((collection) => {
            const isExpanded = expandedCollectionIds.has(collection.id) || searchIsActive;
            return (
            <section className="card list-card" key={collection.id} aria-label={collection.name}>
              <button className="list-card-header" type="button" aria-expanded={isExpanded} aria-controls={`collection-${collection.id}`} onClick={() => toggleCollection(collection.id)}>
                {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                <FolderOpen size={16} /><span className="list-card-name">{collection.name}</span><span className="count-badge">{collection.requests.length}</span>
              </button>
              {isExpanded && <ul className="list" id={`collection-${collection.id}`}>
                {collection.visibleRequests.map((savedRequest) => (
                  <li className="list-row" key={savedRequest.id}>
                    <button className="list-main" type="button" onClick={() => openRequest(savedRequest, collection.name)}>
                      <span className={methodClass(savedRequest.method)}>{savedRequest.method}</span>
                      <span className="list-text"><span className="list-title">{savedRequest.name}</span><span className="list-sub">{displayUrl(savedRequest.url, false)}</span></span>
                    </button>
                    <button className="icon-button icon-danger" type="button" title={`Delete ${savedRequest.name}`} aria-label={`Delete ${savedRequest.name}`} onClick={() => void handleDelete(savedRequest.id)}><Trash2 size={15} /></button>
                  </li>
                ))}
              </ul>}
            </section>
            );
          })}
          {filteredCollections.length === 0 && <p className="empty-note">No collections or requests match “{collectionSearch}”.</p>}
          <label className="check-row"><input type="checkbox" checked={includeSecrets} onChange={(event) => setIncludeSecrets(event.target.checked)} /><span>Include secrets in export. Request bodies are always included and may contain secrets.</span></label>
        </>
      )}
    </>
  );

  const renderHistory = () => (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1>History</h1>
        </div>
        <button className="button button-secondary" type="button" onClick={() => void handleClearHistory()} disabled={history.length === 0}><Trash2 size={15} /> Clear history</button>
      </div>
      {!keepHistory && <div className="callout callout-info"><History size={15} /><p>History is turned off. Turn it on in Settings to record sent requests.</p></div>}
      {history.length === 0 ? (
        <EmptyState icon={<History size={20} />} title="No requests sent yet">Requests you send appear here, newest first. The last 50 are kept on this device.</EmptyState>
      ) : (
        <section className="card list-card">
          <ul className="list">
            {history.map((entry) => (
              <li className="list-row" key={entry.id}>
                <button className="list-main" type="button" onClick={() => openRequest(entry.request)}>
                  <span className={methodClass(entry.request.method)}>{entry.request.method}</span>
                  <span className="list-text"><span className="list-title">{displayUrl(entry.request.url, false)}</span><span className="list-sub">{formatTime(entry.sentAt)}{entry.elapsed !== null ? ` · ${entry.elapsed} ms` : ''}</span></span>
                </button>
                <span className={`status-pill ${entry.status === null || entry.status >= 400 ? 'is-error' : entry.status >= 300 ? 'is-info' : 'is-success'}`}>{entry.status ?? 'Failed'}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );

  const renderEnvironments = () => (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1>Environments</h1>
        </div>
        <div className="heading-actions">
          {importControls}
          <button className="button button-primary" type="button" onClick={addEnvironment}><Plus size={15} /> New environment</button>
        </div>
      </div>
      {!editingEnvironment ? (
        <EmptyState icon={<Layers size={20} />} title="No environments yet">Define variables like <code>baseUrl</code> or <code>token</code>, then use them as <code>{'{{baseUrl}}'}</code> in URLs, headers, bodies and auth. Import a Postman environment file or collection to start with your existing ones.</EmptyState>
      ) : (
        <section className="card env-card">
          <div className="env-toolbar">
            <select className="input select" value={editingEnvironment.id} onChange={(event) => setEditingEnvId(event.target.value)} aria-label="Environment to edit">
              {environments.map((environment) => <option key={environment.id} value={environment.id}>{environment.name}{environment.id === activeEnvId ? ' (active)' : ''}</option>)}
            </select>
            <button className="button button-secondary" type="button" onClick={() => persistEnvironments(environments, editingEnvironment.id)} disabled={editingEnvironment.id === activeEnvId}>{editingEnvironment.id === activeEnvId ? 'Active' : 'Set active'}</button>
            <button className="icon-button icon-danger" type="button" title="Delete environment" aria-label="Delete environment" onClick={() => deleteEnvironment(editingEnvironment.id)}><Trash2 size={15} /></button>
          </div>
          <label className="field-label" htmlFor="env-name">Name<input id="env-name" className="input" value={editingEnvironment.name} onChange={(event) => updateEnvironment(editingEnvironment.id, { name: event.target.value })} /></label>
          <div className="env-rows">
            {editingEnvironment.variables.map((variable, index) => (
              <div className="env-row" key={index}>
                <input type="checkbox" checked={variable.enabled} aria-label={`Variable ${index + 1} enabled`} onChange={(event) => updateVariable(index, { enabled: event.target.checked })} />
                <input className="input" value={variable.key} aria-label={`Variable ${index + 1} name`} placeholder="name" spellCheck={false} onChange={(event) => updateVariable(index, { key: event.target.value })} />
                <input className="input" type={variable.secret && !showSecrets ? 'password' : 'text'} autoComplete="off" value={variable.value} aria-label={`Variable ${index + 1} value`} placeholder="value" spellCheck={false} onChange={(event) => updateVariable(index, { value: event.target.value })} />
                <label className="check-row env-secret" title="Mask this value"><input type="checkbox" checked={variable.secret} onChange={(event) => updateVariable(index, { secret: event.target.checked })} /><span>Secret</span></label>
                <button className="icon-button icon-danger" type="button" title="Remove variable" aria-label={`Remove variable ${index + 1}`} onClick={() => updateEnvironment(editingEnvironment.id, { variables: editingEnvironment.variables.filter((_, position) => position !== index) })}><X size={14} /></button>
              </div>
            ))}
          </div>
          <div className="inline-actions">
            <button className="button button-secondary" type="button" onClick={() => updateEnvironment(editingEnvironment.id, { variables: [...editingEnvironment.variables, createVariable()] })}><Plus size={15} /> Add variable</button>
            <label className="check-row"><input type="checkbox" checked={showSecrets} onChange={(event) => setShowSecrets(event.target.checked)} /><span>Reveal secrets</span></label>
          </div>
          <p className="caption">Variables resolve when you send, in the URL, headers, body and auth. Saved requests and history keep the <code>{'{{placeholders}}'}</code>. Values are stored unencrypted on this device.</p>
        </section>
      )}
    </>
  );

  const renderSettings = () => (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Workspace</p>
          <h1>Settings</h1>
        </div>
      </div>
      <section className="card settings-card">
        <div className="setting-row">
          <div><h2>Appearance</h2><p className="caption">System follows your operating system.</p></div>
          <SegmentedControl label="Theme" value={themePreference} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} onChange={changeThemePreference} />
        </div>
        <div className="setting-row">
          <div><h2>Request history</h2><p className="caption">Keep the last 50 sent requests on this device.</p></div>
          <label className="switch"><input type="checkbox" role="switch" checked={keepHistory} onChange={(event) => changeKeepHistory(event.target.checked)} /><span className="switch-track" aria-hidden="true" /><span className="sr-only">Keep request history</span></label>
        </div>
        <div className="setting-row">
          <div><h2>Export secrets</h2><p className="caption">Include auth, cookies and secret parameters in exported JSON.</p></div>
          <label className="switch"><input type="checkbox" role="switch" checked={includeSecrets} onChange={(event) => setIncludeSecrets(event.target.checked)} /><span className="switch-track" aria-hidden="true" /><span className="sr-only">Include secrets in export</span></label>
        </div>
        <div className="setting-row">
          <div><h2>Local data</h2><p className="caption">{savedCount} saved request{savedCount === 1 ? '' : 's'} · {history.length} history entr{history.length === 1 ? 'y' : 'ies'}. Saved data stays on this device and isn’t encrypted by apiVU.</p></div>
          <div className="inline-actions">
            <button className="button button-secondary" type="button" onClick={() => void handleClearHistory()} disabled={history.length === 0}>Clear history</button>
            <button className="button button-danger" type="button" onClick={() => void handleClear()} disabled={collections.length === 0}><Trash2 size={15} /> Clear collections</button>
            <button className="button button-danger" type="button" onClick={() => { if (window.confirm('Delete every environment from this device?')) { persistEnvironments([], null); setEditingEnvId(null); setNotice('All environments were deleted.'); } }} disabled={environments.length === 0}><Trash2 size={15} /> Clear environments</button>
          </div>
        </div>
      </section>
    </>
  );

  return (
    <div className={`app-shell ${isTabView ? 'is-tab' : ''}`} data-theme={theme}>
      <header className="app-header">
        <div className="brand-lockup">
          <img className="brand-mark" src="/icons/128.png" alt="" width={30} height={30} />
          <div>
            <p className="brand-name">apiVU</p>
            <p className="brand-caption">LOCAL API WORKSPACE</p>
          </div>
        </div>
        <div className="header-actions">
          <button className="icon-button" type="button" title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`} onClick={() => changeThemePreference(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <Moon size={17} /> : <Sun size={17} />}
          </button>
          <button className="icon-button" type="button" title={isTabView ? 'Back to side panel' : 'Open in full window'} aria-label={isTabView ? 'Back to side panel' : 'Open in full window'} onClick={() => void toggleViewMode()}>
            {isTabView ? <PanelRight size={17} /> : <Maximize2 size={17} />}
          </button>
          <button className={`icon-button ${view === 'collections' ? 'is-active' : ''}`} type="button" title="Collections" aria-label="Collections" onClick={() => setView('collections')}>
            <FolderOpen size={17} />
          </button>
          <button className="icon-button" type="button" title="Export collections" aria-label="Export collections" onClick={handleExport} disabled={collections.length === 0}>
            <Download size={17} />
          </button>
        </div>
      </header>

      <div className="app-body">
        <nav className="sidebar" aria-label="Workspace">
          <ul className="nav-list">
            {navItems.map((item) => (
              <li key={item.view}>
                <button type="button" className="nav-item" aria-current={view === item.view ? 'page' : undefined} title={item.label} onClick={() => setView(item.view)}>
                  {item.icon}<span className="nav-label">{item.label}</span>
                  {item.view === 'collections' && savedCount > 0 && <span className="nav-count">{savedCount}</span>}
                </button>
              </li>
            ))}
          </ul>
          <div className="nav-divider" />
          <ul className="nav-list">
            <li>
              <button type="button" className="nav-item" aria-current={view === 'settings' ? 'page' : undefined} title="Settings" onClick={() => setView('settings')}>
                <Settings size={17} strokeWidth={1.85} /><span className="nav-label">Settings</span>
              </button>
            </li>
          </ul>
        </nav>

        <main className="workspace">
          <div className="workspace-inner">
            {view === 'requests' && renderRequests()}
            {view === 'collections' && renderCollections()}
            {view === 'history' && renderHistory()}
            {view === 'environments' && renderEnvironments()}
            {view === 'settings' && renderSettings()}
          </div>
        </main>
      </div>

      <footer className="status-bar">
        <span className="status-left"><span className="status-dot" aria-hidden="true" />apiVU {version}<span className="status-extra"> · Local only, nothing is uploaded</span></span>
        <span className="status-right">
          <span className="credit">Compiled with conviction <Rocket className="credit-icon" size={13} aria-label="rocket" /> by <a href="https://apivu.rajendrakhope.com/" target="_blank" rel="noreferrer">Rajendra</a></span>
          <a className="status-link" href="https://github.com/bkrajendra/apivu" target="_blank" rel="noreferrer" title="apiVU on GitHub"><Github size={13} aria-hidden="true" /><span>GitHub</span></a>
        </span>
      </footer>

      {showCode && request && (
        <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowCode(false); }}>
          <section className="code-dialog" role="dialog" aria-modal="true" aria-labelledby="code-dialog-title">
            <header className="code-dialog-header">
              <div><h2 id="code-dialog-title">Generate request code</h2><p className="caption">Generated locally from the current request.</p></div>
              <button className="icon-button" type="button" aria-label="Close code dialog" onClick={() => setShowCode(false)}><X size={16} /></button>
            </header>
            <div className="code-dialog-toolbar">
              <SegmentedControl label="Code language" value={codeLanguage} options={[{ value: 'curl', label: 'Shell (cURL)' }, { value: 'javascript', label: 'JavaScript' }]} onChange={setCodeLanguage} />
              <button className="button button-primary" type="button" disabled={!codeResult.code || Boolean(codeResult.error)} onClick={() => void copyText(codeResult.code, 'Request code copied.')}><Copy size={14} /> Copy code</button>
            </div>
            {codeResult.error
              ? <p className="inline-error" role="alert"><AlertTriangle size={14} />{codeResult.error}</p>
              : <textarea className="input code-text code-output" aria-label="Generated request code" value={codeResult.code} readOnly spellCheck={false} />}
            <p className="caption">Generated code includes configured headers and credentials. File uploads use placeholders; select the same files in the generated snippet before running it.</p>
          </section>
        </div>
      )}
      {notice && <div className="toast" role="status"><Check size={15} />{notice}<button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')}><X size={14} /></button></div>}
    </div>
  );
}

export default App;
