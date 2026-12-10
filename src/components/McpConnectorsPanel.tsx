import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Globe,
  LoaderCircle,
  Lock,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react';
import type {
  McpCatalogCategory,
  McpCatalogPreset,
  McpConnector,
  McpConnectorCreateInput,
  McpConnectorsListResponse,
  McpExportClientId,
  McpExportConfigResponse,
  McpTransport,
} from '../../shared/mcp-connectors';
import { api } from '../api';
import { useI18n } from '../i18n';
import { isObserver } from '../lib/uiTelemetry';
import { talkToAgentWithContext } from '../lib/t3SideChannelActions';
import { McpBrandLogo, McpClientLogo } from './McpBrandLogo';
import '../styles/mcp-connectors.css';

interface DraftHeader {
  name: string;
  value: string;
}

interface DraftEnv {
  key: string;
  value: string;
}

type GalleryFilter = 'all' | 'connected' | McpCatalogCategory;

function observerSafe(): boolean {
  try {
    return isObserver();
  } catch {
    return false;
  }
}

function splitCommandArgs(raw: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        out.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) out.push(current);
  return out;
}

export function McpConnectorsPanel({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const observer = observerSafe();

  const [listData, setListData] = useState<McpConnectorsListResponse | null>(null);
  const [exportData, setExportData] = useState<McpExportConfigResponse | null>(null);
  const [loading, setLoading] = useState(!observer);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Marketplace Gallery filter state
  const [galleryFilter, setGalleryFilter] = useState<GalleryFilter>('all');
  const [galleryQuery, setGalleryQuery] = useState('');

  // Inbound export state
  const [activeClient, setActiveClient] = useState<McpExportClientId>('claude-code');
  const [copiedClient, setCopiedClient] = useState<McpExportClientId | null>(null);
  const [boardToolsOpen, setBoardToolsOpen] = useState(false);
  const [boardToolQuery, setBoardToolQuery] = useState('');

  // External connectors UI state
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  // Add Connector Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('github');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [transport, setTransport] = useState<McpTransport>('http');
  const [url, setUrl] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [authHeader, setAuthHeader] = useState('Authorization');
  const [authPrefix, setAuthPrefix] = useState('Bearer ');
  const [authPlaceholder, setAuthPlaceholder] = useState('Bearer token or API key');
  const [extraHeaders, setExtraHeaders] = useState<DraftHeader[]>([]);
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [envRows, setEnvRows] = useState<DraftEnv[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    if (observer) return;
    setLoading(true);
    setError(null);
    try {
      const [connectorsRes, exportRes] = await Promise.all([
        api.mcpConnectors(signal),
        api.mcpExportConfig(signal),
      ]);
      setListData(connectorsRes);
      setExportData(exportRes);
    } catch (err) {
      if (signal?.aborted) return;
      setError(err instanceof Error ? err.message : (fr ? 'Impossible de charger les connecteurs MCP.' : 'Could not load MCP connectors.'));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [observer, fr]);

  useEffect(() => {
    if (observer) return;
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll, observer]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const applyPreset = useCallback((preset: McpCatalogPreset) => {
    setSelectedPresetId(preset.id);
    setName(preset.id.startsWith('custom-') ? '' : preset.name);
    setDescription(fr ? preset.descriptionFr : preset.description);
    setTransport(preset.transport);
    setUrl(preset.defaultUrl ?? '');
    setAuthToken('');
    setAuthHeader(preset.authHeader ?? 'Authorization');
    setAuthPrefix(preset.authPrefix ?? 'Bearer ');
    setAuthPlaceholder(preset.authPlaceholder ?? (fr ? 'Jeton ou clé API' : 'Token or API key'));
    setExtraHeaders([]);
    setCommand(preset.defaultCommand ?? '');
    setArgsText((preset.defaultArgs ?? []).join(' '));
    setEnvRows((preset.envPlaceholderKeys ?? []).map(key => ({ key, value: '' })));
    setDrawerError(null);
  }, [fr]);

  const openAddDrawer = useCallback((presetId?: string) => {
    const catalog = listData?.catalog ?? [];
    const target = catalog.find(p => p.id === presetId) ?? catalog[0];
    if (target) applyPreset(target);
    setDrawerOpen(true);
  }, [listData?.catalog, applyPreset]);

  const connectorsByPreset = useMemo(() => {
    const map = new Map<string, McpConnector>();
    for (const c of listData?.connectors ?? []) {
      const key = c.presetId ?? c.slug;
      if (key && !map.has(key)) map.set(key, c);
    }
    return map;
  }, [listData?.connectors]);

  const filteredCatalog = useMemo(() => {
    const items = listData?.catalog ?? [];
    const q = galleryQuery.trim().toLowerCase();
    return items.filter(preset => {
      if (galleryFilter === 'connected') {
        if (!connectorsByPreset.has(preset.id)) return false;
      } else if (galleryFilter !== 'all' && preset.category !== galleryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        preset.name.toLowerCase().includes(q)
        || preset.description.toLowerCase().includes(q)
        || preset.descriptionFr.toLowerCase().includes(q)
        || preset.category.toLowerCase().includes(q)
      );
    });
  }, [listData?.catalog, galleryFilter, galleryQuery, connectorsByPreset]);

  const filteredBoardTools = useMemo(() => {
    const tools = exportData?.tools ?? [];
    const q = boardToolQuery.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(tool =>
      tool.name.toLowerCase().includes(q)
      || tool.description.toLowerCase().includes(q)
      || tool.category.toLowerCase().includes(q),
    );
  }, [exportData?.tools, boardToolQuery]);

  const activeSnippet = useMemo(() => {
    const snippets = exportData?.snippets ?? [];
    return snippets.find(s => s.id === activeClient) ?? snippets[0] ?? null;
  }, [exportData?.snippets, activeClient]);

  const selectedPreset = useMemo(
    () => (listData?.catalog ?? []).find(p => p.id === selectedPresetId) ?? null,
    [listData?.catalog, selectedPresetId],
  );

  const handleAskAgentToConnect = useCallback((preset?: McpCatalogPreset) => {
    const draft = preset
      ? (fr
          ? `Connecte et teste le serveur MCP ${preset.name} (presetId: "${preset.id}") avec l'outil board_mcp.`
          : `Connect and test the ${preset.name} MCP server (presetId: "${preset.id}") using the board_mcp tool.`)
      : (fr
          ? `Utilise l'outil board_mcp (action "catalog", puis "connect") pour connecter et tester un serveur MCP : `
          : `Use the board_mcp tool (action "catalog", then "connect") to connect and test an MCP server: `);
    talkToAgentWithContext(
      {
        id: 'page:mcp-connectors',
        kind: 'page',
        label: preset ? `MCP · ${preset.name}` : 'MCP Connectors Hub',
        path: '/agents?view=mcp',
        summary: 'Use board_mcp (catalog / list / connect / test / toggle / remove / export_config) to manage MCP connectors directly.',
      },
      { draft },
    );
  }, [fr]);

  const handleCopySnippet = async () => {
    if (!activeSnippet) return;
    try {
      await navigator.clipboard.writeText(activeSnippet.content);
      setCopiedClient(activeSnippet.id);
      setTimeout(() => {
        setCopiedClient(prev => (prev === activeSnippet.id ? null : prev));
      }, 2200);
    } catch {
      setError(fr ? 'Impossible de copier dans le presse-papiers.' : 'Could not copy to clipboard.');
    }
  };

  const upsertConnectorInState = (connector: McpConnector) => {
    setListData(prev => {
      if (!prev) return prev;
      const exists = prev.connectors.some(c => c.id === connector.id);
      const next = exists
        ? prev.connectors.map(c => (c.id === connector.id ? connector : c))
        : [connector, ...prev.connectors];
      return { ...prev, connectors: next };
    });
  };

  const handleTest = async (connector: McpConnector) => {
    setTestingId(connector.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.mcpTestConnector(connector.id);
      upsertConnectorInState(res.connector);
      if (res.ok) {
        setExpandedTools(prev => ({ ...prev, [connector.id]: true }));
        setNotice(
          fr
            ? `${connector.name} connecté (${res.latencyMs} ms · ${res.toolCount} outils).`
            : `${connector.name} connected (${res.latencyMs} ms · ${res.toolCount} tools).`,
        );
      } else {
        setError(res.error ?? (fr ? 'Le test MCP a échoué.' : 'MCP handshake failed.'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : (fr ? 'Le test MCP a échoué.' : 'MCP handshake failed.'));
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleEnabled = async (connector: McpConnector) => {
    setBusyId(connector.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.mcpUpdateConnector(connector.id, { enabled: !connector.enabled });
      upsertConnectorInState(res.connector);
    } catch (err) {
      setError(err instanceof Error ? err.message : (fr ? 'Mise à jour impossible.' : 'Could not update connector.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (connector: McpConnector) => {
    setBusyId(connector.id);
    setError(null);
    setNotice(null);
    try {
      await api.mcpDeleteConnector(connector.id);
      setListData(prev => (prev ? { ...prev, connectors: prev.connectors.filter(c => c.id !== connector.id) } : prev));
      setNotice(fr ? `Connecteur « ${connector.name} » supprimé.` : `Removed "${connector.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : (fr ? 'Suppression impossible.' : 'Could not delete connector.'));
    } finally {
      setBusyId(null);
    }
  };

  const submitConnector = async (event: FormEvent, runTestAfter: boolean) => {
    event.preventDefault();
    setDrawerError(null);
    setError(null);
    setNotice(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setDrawerError(fr ? 'Donnez un nom au connecteur.' : 'Please enter a connector name.');
      return;
    }

    const payload: McpConnectorCreateInput = {
      name: trimmedName,
      presetId: selectedPresetId || null,
      description: description.trim(),
      transport,
      enabled: true,
    };

    if (transport === 'http') {
      const trimmedUrl = url.trim();
      if (!trimmedUrl) {
        setDrawerError(fr ? 'Saisissez une URL MCP (https://…).' : 'Please enter an MCP endpoint URL.');
        return;
      }
      const headers: DraftHeader[] = [];
      const token = authToken.trim();
      if (token) {
        const value = authPrefix && !token.toLowerCase().startsWith(authPrefix.trim().toLowerCase())
          ? `${authPrefix}${token}`
          : token;
        headers.push({ name: authHeader.trim() || 'Authorization', value });
      }
      for (const h of extraHeaders) {
        if (h.name.trim() && h.value.trim()) {
          headers.push({ name: h.name.trim(), value: h.value.trim() });
        }
      }
      payload.url = trimmedUrl;
      if (headers.length) payload.headers = headers;
    } else {
      const trimmedCmd = command.trim();
      if (!trimmedCmd) {
        setDrawerError(fr ? 'Saisissez la commande locale à lancer.' : 'Please enter a local command.');
        return;
      }
      payload.command = trimmedCmd;
      payload.args = splitCommandArgs(argsText);
      const env: Record<string, string> = {};
      for (const row of envRows) {
        if (row.key.trim() && row.value !== '') {
          env[row.key.trim()] = row.value;
        }
      }
      if (Object.keys(env).length) payload.env = env;
    }

    setSubmitting(true);
    try {
      const created = await api.mcpCreateConnector(payload);
      upsertConnectorInState(created.connector);
      setDrawerOpen(false);
      if (runTestAfter) {
        await handleTest(created.connector);
      } else {
        setNotice(fr ? `Connecteur « ${created.connector.name} » ajouté.` : `Added "${created.connector.name}".`);
      }
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : (fr ? 'Impossible d’enregistrer le connecteur.' : 'Could not save connector.'));
    } finally {
      setSubmitting(false);
    }
  };

  if (observer) {
    return (
      <div className={`mcp-hub${compact ? ' mcp-hub--compact' : ''}`}>
        <div className="mcp-banner mcp-banner--observer" role="status">
          <ShieldAlert size={18} aria-hidden="true" style={{ flexShrink: 0 }} />
          <div>
            <strong>{fr ? 'Mode observateur (lecture seule)' : 'Observer mode (read-only)'}</strong>
            <div style={{ fontSize: 12.5, color: 'var(--text-2)', marginTop: 2 }}>
              {fr
                ? 'Les connecteurs MCP et la configuration des outils sont réservés au propriétaire de l’espace.'
                : 'MCP connectors and agent credentials are restricted to the workspace owner.'}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const connectors = listData?.connectors ?? [];
  const catalog = listData?.catalog ?? [];
  const stdioAllowed = listData?.stdioAllowed ?? false;

  const categoryTabs: Array<{ id: GalleryFilter; label: string }> = [
    { id: 'all', label: fr ? 'Tout' : 'All' },
    ...(connectors.length > 0 ? [{ id: 'connected' as const, label: `${fr ? 'Connectés' : 'Connected'} (${connectors.length})` }] : []),
    { id: 'code', label: 'Code' },
    { id: 'docs', label: fr ? 'Docs & Design' : 'Docs & Design' },
    { id: 'comms', label: fr ? 'Messages' : 'Comms' },
    { id: 'data', label: 'Data' },
    { id: 'browser', label: fr ? 'Local & Web' : 'Local & Web' },
    { id: 'custom', label: fr ? 'Personnalisé' : 'Custom' },
  ];

  return (
    <div className={`mcp-hub${compact ? ' mcp-hub--compact' : ''}`}>
      {error && (
        <div className="mcp-banner mcp-banner--error" role="alert">
          <TriangleAlert size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="mcp-banner mcp-banner--ok" role="status">
          <CheckCircle2 size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{notice}</span>
        </div>
      )}

      {/* Visual MCP Integrations Marketplace + Connected Servers */}
      <section className="mcp-card mcp-card--gallery" aria-labelledby="mcp-outbound-heading">
        <div className="mcp-card__head">
          <div className="mcp-card__title-group">
            <span className="mcp-card__eyebrow">
              <Sparkles size={12} aria-hidden="true" />
              <span>{fr ? 'Connecteurs MCP' : 'MCP Integrations'}</span>
            </span>
            <h3 id="mcp-outbound-heading" className="mcp-card__title">
              {fr ? 'Connectez vos outils en un clic' : 'Connect your tools in one click'}
            </h3>
            <p className="mcp-card__sub">
              {fr
                ? 'Branchez GitHub, Linear, Notion, Figma, Supabase, Slack ou laissez vos agents les installer eux-mêmes via board_mcp.'
                : 'Connect GitHub, Linear, Notion, Figma, Supabase, Slack — or let any agent install and test them directly via board_mcp.'}
            </p>
          </div>
          <div className="mcp-card__actions">
            {listData?.encryptionActive && (
              <span className="mcp-pill" title={fr ? 'Jetons chiffrés au repos en AES-256-GCM' : 'Tokens encrypted at rest with AES-256-GCM'}>
                <Lock size={11} aria-hidden="true" />
                <span>AES-256-GCM</span>
              </span>
            )}
            <button
              type="button"
              className="mcp-btn"
              onClick={() => handleAskAgentToConnect()}
              title={fr ? 'Ouvrir le chat agent pour installer un MCP automatiquement via board_mcp' : 'Ask an agent to connect and test an MCP server using board_mcp'}
            >
              <Bot size={14} aria-hidden="true" />
              <span>{fr ? 'Installer via un agent' : 'Ask agent to connect'}</span>
            </button>
            <button
              type="button"
              className="mcp-btn mcp-btn--primary"
              onClick={() => openAddDrawer('custom-http')}
            >
              <Plus size={14} aria-hidden="true" />
              <span>{fr ? 'Ajouter un MCP' : 'Add Connector'}</span>
            </button>
          </div>
        </div>

        {/* Agent Self-Service Callout Strip */}
        <div className="mcp-agent-strip" data-mcp-agent-self-service>
          <div className="mcp-agent-strip__left">
            <span className="mcp-agent-strip__badge">
              <Bot size={13} aria-hidden="true" />
              <code>board_mcp</code>
            </span>
            <span className="mcp-agent-strip__text">
              {fr
                ? 'Vos agents Claude, Codex, Gemini et Clicky peuvent lister le catalogue, connecter et tester n’importe quel serveur MCP eux-mêmes.'
                : 'Your Claude, Codex, Gemini, and Clicky agents can browse presets, connect, and live-test any MCP server autonomously.'}
            </span>
          </div>
        </div>

        {/* Active Connected Servers (if any) */}
        {connectors.length > 0 && (
          <div className="mcp-connected-block">
            <div className="mcp-section-kicker">
              <span>{fr ? 'Serveurs connectés' : 'Connected servers'}</span>
              <span className="mcp-pill mcp-pill--live">{connectors.length}</span>
            </div>
            <div className="mcp-connector-list">
              {connectors.map(connector => {
                const isTesting = testingId === connector.id;
                const isBusy = busyId === connector.id || isTesting;
                const isExpanded = Boolean(expandedTools[connector.id]);
                const targetSummary = connector.transport === 'http'
                  ? connector.url
                  : [connector.command, ...connector.args].filter(Boolean).join(' ');

                return (
                  <article
                    key={connector.id}
                    className={`mcp-connector-row${connector.enabled ? '' : ' is-disabled'}`}
                  >
                    <div className="mcp-connector-row__main">
                      <div className="mcp-connector-row__lead">
                        <McpBrandLogo
                          presetId={connector.presetId}
                          name={connector.name}
                          transport={connector.transport}
                          size={19}
                        />
                        <div className="mcp-connector-row__info">
                          <div className="mcp-connector-row__title-line">
                            <span
                              className={`mcp-status-dot${
                                connector.status === 'connected'
                                  ? ' mcp-status-dot--connected'
                                  : connector.status === 'error'
                                    ? ' mcp-status-dot--error'
                                    : ''
                              }`}
                              title={connector.status}
                              aria-label={connector.status}
                            />
                            <span className="mcp-connector-row__name">{connector.name}</span>
                            <span className="mcp-pill mcp-pill--mono">
                              {connector.transport === 'http' ? 'HTTP/SSE' : 'stdio'}
                            </span>
                            {!connector.enabled && (
                              <span className="mcp-pill">{fr ? 'Désactivé' : 'Disabled'}</span>
                            )}
                            {connector.latencyMs !== null && (
                              <span className={`mcp-pill ${connector.status === 'connected' ? 'mcp-pill--live' : ''}`}>
                                {connector.latencyMs} ms
                              </span>
                            )}
                            {connector.serverInfo?.name && (
                              <span className="mcp-pill mcp-pill--mono">
                                {connector.serverInfo.name}{connector.serverInfo.version ? ` v${connector.serverInfo.version}` : ''}
                              </span>
                            )}
                          </div>

                          {targetSummary && (
                            <div className="mcp-connector-row__target">{targetSummary}</div>
                          )}

                          <div className="mcp-connector-row__meta">
                            {connector.headers.map(h => (
                              <span key={h.name} className="mcp-pill mcp-pill--mono" title={fr ? 'En-tête chiffré (aperçu masqué)' : 'Encrypted header (masked hint)'}>
                                {h.secret ? <Lock size={10} aria-hidden="true" /> : null}
                                <span>{h.name}: {h.hint}</span>
                              </span>
                            ))}
                            {connector.envKeys.length > 0 && (
                              <span className="mcp-pill mcp-pill--mono">
                                <Lock size={10} aria-hidden="true" />
                                <span>ENV: {connector.envKeys.join(', ')}</span>
                              </span>
                            )}
                            {connector.tools.length > 0 && (
                              <button
                                type="button"
                                className="mcp-btn mcp-btn--sm mcp-btn--ghost"
                                aria-expanded={isExpanded}
                                onClick={() => setExpandedTools(prev => ({ ...prev, [connector.id]: !prev[connector.id] }))}
                              >
                                {isExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                                <Wrench size={12} aria-hidden="true" />
                                <span>
                                  {connector.tools.length} {fr ? 'outils découverts' : 'discovered tools'}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="mcp-connector-row__actions">
                        <button
                          type="button"
                          className="mcp-btn mcp-btn--sm"
                          disabled={isBusy}
                          onClick={() => void handleTest(connector)}
                        >
                          {isTesting
                            ? <LoaderCircle size={13} className="spin" aria-hidden="true" />
                            : <RefreshCw size={13} aria-hidden="true" />}
                          <span>{fr ? 'Tester' : 'Test'}</span>
                        </button>
                        <button
                          type="button"
                          className="mcp-btn mcp-btn--sm"
                          disabled={isBusy}
                          onClick={() => void handleToggleEnabled(connector)}
                          title={connector.enabled ? (fr ? 'Désactiver' : 'Disable') : (fr ? 'Activer' : 'Enable')}
                        >
                          <Power size={13} aria-hidden="true" />
                          <span>{connector.enabled ? (fr ? 'Actif' : 'Enabled') : (fr ? 'Inactif' : 'Disabled')}</span>
                        </button>
                        <button
                          type="button"
                          className="mcp-btn mcp-btn--sm mcp-btn--danger"
                          disabled={isBusy}
                          onClick={() => void handleDelete(connector)}
                          aria-label={fr ? `Supprimer ${connector.name}` : `Delete ${connector.name}`}
                          title={fr ? 'Supprimer' : 'Delete'}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {connector.status === 'error' && connector.lastError && (
                      <div className="mcp-connector-row__error" role="status">
                        <TriangleAlert size={13} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>{connector.lastError}</span>
                      </div>
                    )}

                    {isExpanded && connector.tools.length > 0 && (
                      <div className="mcp-tool-list" aria-label={fr ? 'Outils découverts' : 'Discovered tools'}>
                        {connector.tools.map(tool => (
                          <div key={tool.name} className="mcp-tool-item">
                            <div className="mcp-tool-item__top">
                              <span className="mcp-tool-item__name" title={tool.name}>{tool.name}</span>
                            </div>
                            {tool.description && <div className="mcp-tool-item__desc">{tool.description}</div>}
                            {tool.inputSchemaSummary && (
                              <div className="mcp-tool-item__params">({tool.inputSchemaSummary})</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        )}

        {/* Filter Bar + Visual Integration Gallery Grid */}
        {loading && !listData ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-2)' }}>
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            <span>{fr ? 'Chargement du catalogue MCP…' : 'Loading MCP integrations…'}</span>
          </div>
        ) : (
          <div className="mcp-gallery-wrap">
            <div className="mcp-gallery-toolbar">
              <div className="mcp-filter-pills" role="tablist" aria-label={fr ? 'Catégories MCP' : 'MCP categories'}>
                {categoryTabs.map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={galleryFilter === tab.id}
                    className={`mcp-filter-pill${galleryFilter === tab.id ? ' is-active' : ''}`}
                    onClick={() => setGalleryFilter(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <div className="mcp-search mcp-gallery-search">
                <Search size={13} className="mcp-search__icon" aria-hidden="true" />
                <input
                  type="search"
                  className="mcp-search__input"
                  value={galleryQuery}
                  onChange={e => setGalleryQuery(e.target.value)}
                  placeholder={fr ? 'Rechercher GitHub, Notion, Figma…' : 'Search GitHub, Notion, Figma…'}
                  aria-label={fr ? 'Rechercher un connecteur MCP' : 'Search MCP integrations'}
                />
              </div>
            </div>

            <div className="mcp-marketplace-grid" data-mcp-gallery>
              {filteredCatalog.map(preset => {
                const existing = connectorsByPreset.get(preset.id);
                const isConnected = existing?.status === 'connected' && existing.enabled;
                const isTesting = existing ? testingId === existing.id : false;

                return (
                  <article
                    key={preset.id}
                    className={`mcp-app-card${isConnected ? ' is-connected' : ''}`}
                    data-mcp-card={preset.id}
                  >
                    <div className="mcp-app-card__top">
                      <McpBrandLogo presetId={preset.id} name={preset.name} transport={preset.transport} size={21} />
                      <div className="mcp-app-card__badges">
                        {isConnected ? (
                          <span className="mcp-pill mcp-pill--live">
                            <span className="mcp-status-dot mcp-status-dot--connected" style={{ width: 6, height: 6 }} />
                            <span>{fr ? 'Connecté' : 'Connected'}</span>
                          </span>
                        ) : existing ? (
                          <span className="mcp-pill">
                            {fr ? 'Configuré' : 'Added'}
                          </span>
                        ) : (
                          <span className="mcp-pill mcp-pill--mono">
                            {preset.transport === 'http' ? 'HTTP' : 'Local'}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mcp-app-card__body">
                      <h4 className="mcp-app-card__name">{preset.name}</h4>
                      <p className="mcp-app-card__desc">{fr ? preset.descriptionFr : preset.description}</p>
                    </div>

                    <div className="mcp-app-card__foot">
                      {existing ? (
                        <>
                          <button
                            type="button"
                            className="mcp-btn mcp-btn--sm"
                            disabled={isTesting}
                            onClick={() => void handleTest(existing)}
                          >
                            {isTesting
                              ? <LoaderCircle size={12} className="spin" aria-hidden="true" />
                              : <RefreshCw size={12} aria-hidden="true" />}
                            <span>{fr ? 'Tester' : 'Test'}</span>
                          </button>
                          <button
                            type="button"
                            className="mcp-btn mcp-btn--sm mcp-btn--ghost"
                            onClick={() => openAddDrawer(preset.id)}
                          >
                            <Plus size={12} aria-hidden="true" />
                            <span>{fr ? 'Nouveau' : 'Add another'}</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="mcp-btn mcp-btn--sm mcp-app-card__connect"
                            onClick={() => openAddDrawer(preset.id)}
                          >
                            <Plug size={12} aria-hidden="true" />
                            <span>{fr ? 'Connecter' : 'Connect'}</span>
                          </button>
                          <button
                            type="button"
                            className="mcp-btn mcp-btn--sm mcp-btn--ghost"
                            title={fr ? `Demander à un agent de connecter ${preset.name}` : `Ask an agent to connect ${preset.name}`}
                            onClick={() => handleAskAgentToConnect(preset)}
                          >
                            <Bot size={12} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {filteredCatalog.length === 0 && (
              <div className="mcp-empty">
                <p className="mcp-empty__sub">
                  {fr ? 'Aucune intégration ne correspond à ce filtre.' : 'No integrations match this filter.'}
                </p>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Inbound Card — Connect External AI Clients to La Régie */}
      <section className="mcp-card" aria-labelledby="mcp-inbound-heading">
        <div className="mcp-card__head">
          <div className="mcp-card__title-group">
            <span className="mcp-card__eyebrow">
              <Plug size={12} aria-hidden="true" />
              <span>{fr ? 'Serveur MCP LeBoard' : 'LeBoard MCP Server'}</span>
            </span>
            <h3 id="mcp-inbound-heading" className="mcp-card__title">
              {fr ? 'Connecter vos agents à LeBoard' : 'Connect Your Agents to LeBoard'}
            </h3>
            <p className="mcp-card__sub">
              {fr
                ? 'Exposez vos tâches, Inbox, documents, base de connaissances et board_mcp à Claude, Codex, Cursor ou Antigravity.'
                : 'Expose your tasks, Inbox, docs, Knowledge OS, and board_mcp to Claude, Codex, Cursor, or Antigravity in one paste.'}
            </p>
          </div>
          <div className="mcp-card__actions">
            {exportData && (
              <>
                <span className="mcp-pill mcp-pill--accent">
                  <Wrench size={11} aria-hidden="true" />
                  <span>{exportData.toolCount} {fr ? 'outils MCP' : 'MCP tools'}</span>
                </span>
                <span className="mcp-pill mcp-pill--mono">v{exportData.toolsVersion}</span>
              </>
            )}
          </div>
        </div>

        {loading && !exportData ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-2)' }}>
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            <span>{fr ? 'Chargement du registre MCP…' : 'Loading live MCP tool registry…'}</span>
          </div>
        ) : exportData ? (
          <>
            <div className="mcp-tabs" role="tablist" aria-label={fr ? 'Clients MCP' : 'MCP clients'}>
              {exportData.snippets.map(snippet => (
                <button
                  key={snippet.id}
                  type="button"
                  role="tab"
                  aria-selected={activeSnippet?.id === snippet.id}
                  className={`mcp-tab mcp-tab--brand${activeSnippet?.id === snippet.id ? ' is-active' : ''}`}
                  onClick={() => setActiveClient(snippet.id)}
                >
                  <McpClientLogo clientId={snippet.id} size={14} />
                  <span>{snippet.label}</span>
                </button>
              ))}
            </div>

            {activeSnippet && (
              <div className="mcp-snippet">
                <div className="mcp-snippet__bar">
                  <span className="mcp-snippet__file" title={activeSnippet.filename}>{activeSnippet.filename}</span>
                  <button
                    type="button"
                    className="mcp-btn mcp-btn--sm"
                    onClick={() => void handleCopySnippet()}
                  >
                    {copiedClient === activeSnippet.id ? (
                      <>
                        <Check size={13} aria-hidden="true" />
                        <span>{fr ? 'Copié' : 'Copied'}</span>
                      </>
                    ) : (
                      <>
                        <Copy size={13} aria-hidden="true" />
                        <span>{fr ? 'Copier' : 'Copy'}</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="mcp-snippet__code"><code>{activeSnippet.content}</code></pre>
              </div>
            )}

            {activeSnippet && <p className="mcp-snippet__note">{activeSnippet.note}</p>}

            {/* Searchable live Board MCP tool directory */}
            <div className="mcp-tools-disclosure">
              <button
                type="button"
                className="mcp-tools-toggle"
                aria-expanded={boardToolsOpen}
                onClick={() => setBoardToolsOpen(open => !open)}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  {boardToolsOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                  <span>
                    {fr
                      ? `Parcourir les ${exportData.toolCount} outils exposés par LeBoard`
                      : `Browse all ${exportData.toolCount} LeBoard MCP tools`}
                  </span>
                </span>
                <span className="mcp-pill mcp-pill--mono">master_board</span>
              </button>

              {boardToolsOpen && (
                <div className="mcp-tools-panel">
                  <div className="mcp-search">
                    <Search size={13} className="mcp-search__icon" aria-hidden="true" />
                    <input
                      type="search"
                      className="mcp-search__input"
                      value={boardToolQuery}
                      onChange={e => setBoardToolQuery(e.target.value)}
                      placeholder={fr ? 'Filtrer les outils (ex: board_mcp, board_work, recall)…' : 'Filter tools (e.g. board_mcp, board_work, recall)…'}
                      aria-label={fr ? 'Filtrer les outils LeBoard' : 'Filter LeBoard tools'}
                    />
                  </div>
                  <div className="mcp-tool-list">
                    {filteredBoardTools.map(tool => (
                      <div key={tool.name} className="mcp-tool-item">
                        <div className="mcp-tool-item__top">
                          <span className="mcp-tool-item__name" title={tool.name}>{tool.name}</span>
                          <span className="mcp-pill">{tool.category}</span>
                        </div>
                        <div className="mcp-tool-item__desc">{tool.description}</div>
                      </div>
                    ))}
                    {filteredBoardTools.length === 0 && (
                      <div style={{ fontSize: 12.5, color: 'var(--text-2)', padding: '6px 2px' }}>
                        {fr ? 'Aucun outil ne correspond à cette recherche.' : 'No tools match your search.'}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        ) : null}
      </section>

      {/* + Add Connector Drawer */}
      {drawerOpen && (
        <div
          className="mcp-drawer-backdrop"
          role="presentation"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div
            className="mcp-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mcp-add-drawer-title"
          >
            <header className="mcp-drawer__head">
              <div className="mcp-drawer__brand-head">
                <McpBrandLogo
                  presetId={selectedPresetId}
                  name={name || selectedPreset?.name}
                  transport={transport}
                  size={22}
                />
                <div>
                  <h3 id="mcp-add-drawer-title" className="mcp-drawer__title">
                    {selectedPreset && !selectedPreset.id.startsWith('custom-')
                      ? (fr ? `Connecter ${selectedPreset.name}` : `Connect ${selectedPreset.name}`)
                      : (fr ? 'Ajouter un connecteur MCP' : 'Add MCP Connector')}
                  </h3>
                  <p className="mcp-drawer__sub">
                    {selectedPreset
                      ? (fr ? selectedPreset.descriptionFr : selectedPreset.description)
                      : (fr ? 'Configurez un serveur MCP HTTP/SSE ou local.' : 'Configure an HTTP/SSE or local MCP server.')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="mcp-btn mcp-btn--ghost mcp-btn--sm"
                onClick={() => setDrawerOpen(false)}
                aria-label={fr ? 'Fermer' : 'Close'}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>

            <div className="mcp-drawer__body">
              {drawerError && (
                <div className="mcp-banner mcp-banner--error" role="alert">
                  <TriangleAlert size={15} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>{drawerError}</span>
                </div>
              )}

              <div>
                <div className="mcp-field__label" style={{ marginBottom: 8 }}>
                  {fr ? 'Modèle rapide' : 'Quick preset'}
                </div>
                <div className="mcp-preset-strip">
                  {catalog.map(preset => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`mcp-preset-chip${selectedPresetId === preset.id ? ' is-selected' : ''}`}
                      onClick={() => applyPreset(preset)}
                    >
                      <McpBrandLogo presetId={preset.id} name={preset.name} transport={preset.transport} size={14} tile={false} />
                      <span>{preset.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              <form className="mcp-form" onSubmit={e => void submitConnector(e, false)}>
                <div className="mcp-field">
                  <label className="mcp-field__label" htmlFor="mcp-name-input">
                    {fr ? 'Nom du connecteur' : 'Connector Name'}
                  </label>
                  <input
                    id="mcp-name-input"
                    type="text"
                    className="mcp-input"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    placeholder="GitHub, Linear, Internal MCP…"
                    required
                  />
                </div>

                {stdioAllowed && (
                  <div className="mcp-field">
                    <span className="mcp-field__label">{fr ? 'Transport' : 'Transport'}</span>
                    <div className="mcp-tabs" role="radiogroup" aria-label="MCP transport">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={transport === 'http'}
                        className={`mcp-tab${transport === 'http' ? ' is-active' : ''}`}
                        onClick={() => setTransport('http')}
                      >
                        <Globe size={12} aria-hidden="true" style={{ marginRight: 5 }} />
                        Streamable HTTP / SSE
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={transport === 'stdio'}
                        className={`mcp-tab${transport === 'stdio' ? ' is-active' : ''}`}
                        onClick={() => setTransport('stdio')}
                      >
                        <Terminal size={12} aria-hidden="true" style={{ marginRight: 5 }} />
                        {fr ? 'Stdio local' : 'Local Stdio'}
                      </button>
                    </div>
                  </div>
                )}

                {transport === 'http' ? (
                  <>
                    <div className="mcp-field">
                      <label className="mcp-field__label" htmlFor="mcp-url-input">
                        {fr ? 'URL du serveur MCP' : 'MCP Endpoint URL'}
                      </label>
                      <input
                        id="mcp-url-input"
                        type="url"
                        className="mcp-input mcp-input--mono"
                        value={url}
                        onChange={e => setUrl(e.target.value)}
                        placeholder="https://mcp.example.com/mcp"
                        required
                      />
                      <span className="mcp-field__hint">
                        {listData?.isTenant
                          ? (fr ? 'HTTPS requis. Les adresses privées et locales sont bloquées.' : 'HTTPS required. Private and loopback addresses are blocked.')
                          : (fr ? 'HTTPS recommandé (http://127.0.0.1 autorisé en mode local).' : 'HTTPS recommended (http://127.0.0.1 allowed in local mode).')}
                      </span>
                    </div>

                    <div className="mcp-field">
                      <label className="mcp-field__label" htmlFor="mcp-token-input">
                        {authHeader} ({fr ? 'optionnel, chiffré au repos' : 'optional, encrypted at rest'})
                      </label>
                      <input
                        id="mcp-token-input"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        className="mcp-input mcp-input--mono"
                        value={authToken}
                        onChange={e => setAuthToken(e.target.value)}
                        placeholder={authPlaceholder}
                      />
                    </div>

                    <div className="mcp-field">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span className="mcp-field__label">{fr ? 'En-têtes personnalisés' : 'Custom Headers'}</span>
                        <button
                          type="button"
                          className="mcp-btn mcp-btn--sm mcp-btn--ghost"
                          onClick={() => setExtraHeaders(prev => [...prev, { name: '', value: '' }])}
                        >
                          <Plus size={12} aria-hidden="true" />
                          <span>{fr ? 'Ajouter' : 'Add header'}</span>
                        </button>
                      </div>
                      {extraHeaders.map((row, idx) => (
                        <div key={idx} className="mcp-kv-row">
                          <input
                            type="text"
                            className="mcp-input mcp-input--mono"
                            placeholder="X-Workspace-Id"
                            value={row.name}
                            onChange={e => setExtraHeaders(prev => prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)))}
                          />
                          <input
                            type="password"
                            autoComplete="off"
                            className="mcp-input mcp-input--mono"
                            placeholder="value"
                            value={row.value}
                            onChange={e => setExtraHeaders(prev => prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)))}
                          />
                          <button
                            type="button"
                            className="mcp-btn mcp-btn--sm mcp-btn--ghost"
                            onClick={() => setExtraHeaders(prev => prev.filter((_, i) => i !== idx))}
                            aria-label={fr ? 'Retirer' : 'Remove header'}
                          >
                            <X size={13} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="mcp-field">
                      <label className="mcp-field__label" htmlFor="mcp-cmd-input">
                        {fr ? 'Commande' : 'Command'}
                      </label>
                      <input
                        id="mcp-cmd-input"
                        type="text"
                        className="mcp-input mcp-input--mono"
                        value={command}
                        onChange={e => setCommand(e.target.value)}
                        placeholder="npx"
                        required
                      />
                    </div>
                    <div className="mcp-field">
                      <label className="mcp-field__label" htmlFor="mcp-args-input">
                        {fr ? 'Arguments' : 'Arguments'}
                      </label>
                      <input
                        id="mcp-args-input"
                        type="text"
                        className="mcp-input mcp-input--mono"
                        value={argsText}
                        onChange={e => setArgsText(e.target.value)}
                        placeholder="-y @playwright/mcp@latest"
                      />
                    </div>
                    <div className="mcp-field">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span className="mcp-field__label">{fr ? 'Variables d’environnement' : 'Environment Variables'}</span>
                        <button
                          type="button"
                          className="mcp-btn mcp-btn--sm mcp-btn--ghost"
                          onClick={() => setEnvRows(prev => [...prev, { key: '', value: '' }])}
                        >
                          <Plus size={12} aria-hidden="true" />
                          <span>{fr ? 'Ajouter' : 'Add env'}</span>
                        </button>
                      </div>
                      {envRows.map((row, idx) => (
                        <div key={idx} className="mcp-kv-row">
                          <input
                            type="text"
                            className="mcp-input mcp-input--mono"
                            placeholder="DATABASE_URL"
                            value={row.key}
                            onChange={e => setEnvRows(prev => prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)))}
                          />
                          <input
                            type="password"
                            autoComplete="off"
                            className="mcp-input mcp-input--mono"
                            placeholder="value"
                            value={row.value}
                            onChange={e => setEnvRows(prev => prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)))}
                          />
                          <button
                            type="button"
                            className="mcp-btn mcp-btn--sm mcp-btn--ghost"
                            onClick={() => setEnvRows(prev => prev.filter((_, i) => i !== idx))}
                            aria-label={fr ? 'Retirer' : 'Remove env var'}
                          >
                            <X size={13} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                <div className="mcp-form__footer">
                  <button
                    type="button"
                    className="mcp-btn"
                    disabled={submitting}
                    onClick={() => setDrawerOpen(false)}
                  >
                    {fr ? 'Annuler' : 'Cancel'}
                  </button>
                  <button
                    type="submit"
                    className="mcp-btn"
                    disabled={submitting}
                  >
                    {submitting ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : null}
                    <span>{fr ? 'Enregistrer' : 'Save'}</span>
                  </button>
                  <button
                    type="button"
                    className="mcp-btn mcp-btn--primary"
                    disabled={submitting}
                    onClick={e => void submitConnector(e, true)}
                  >
                    {submitting ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Plug size={13} aria-hidden="true" />}
                    <span>{fr ? 'Enregistrer et tester' : 'Save & Test'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
