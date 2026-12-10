import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, LoaderCircle, LogOut, PlugZap, RefreshCw } from 'lucide-react';
import { api, ApiFailure } from '../../api';
import { failureText, useI18n } from '../../i18n';
import { Dialog } from '../Dialog';
import { ProviderGlyph } from '../Glyphs';
import type { Provider } from '../../../shared/contracts';
import type { T3ProviderAuthState, T3ProviderCatalog } from '../../../shared/t3-chat';

function toGlyph(raw: string): Provider {
  if (raw === 'claude' || raw === 'codex' || raw === 'gemini') return raw;
  return 'other';
}

function isProviderReady(provider: T3ProviderCatalog): boolean {
  const st = provider.status.toLowerCase();
  return provider.enabled && (st === 'ready' || st === 'available' || st === 'connected') && provider.authStatus !== 'unauthenticated';
}

export function T3ProvidersDialog({
  open,
  onClose,
  providers,
  canManageProviders,
  t3BaseUrl,
  observer,
  onRefreshOverview,
}: {
  open: boolean;
  onClose: () => void;
  providers: readonly T3ProviderCatalog[];
  canManageProviders: boolean;
  t3BaseUrl?: string;
  observer: boolean;
  onRefreshOverview: () => void;
}) {
  const { t } = useI18n();
  const c = t.t3chat;
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [authFlow, setAuthFlow] = useState<T3ProviderAuthState | null>(null);
  const [callbackUrl, setCallbackUrl] = useState('');
  const [credValues, setCredValues] = useState<Record<string, string>>({});
  const [copiedCode, setCopiedCode] = useState(false);

  const safeT3SettingsBase = t3BaseUrl ? `${t3BaseUrl.replace(/\/+$/, '')}/settings/providers` : 'http://127.0.0.1:3773/settings/providers';
  const settingsUrlFor = (instanceId?: string) =>
    instanceId ? `${safeT3SettingsBase}?instanceId=${encodeURIComponent(instanceId)}` : safeT3SettingsBase;

  const formatErr = useCallback(
    (err: unknown) => (err instanceof ApiFailure ? failureText(err, t) : err instanceof Error ? err.message : String(err)),
    [t],
  );

  const refreshOverview = useRef(onRefreshOverview);
  useEffect(() => { refreshOverview.current = onRefreshOverview; }, [onRefreshOverview]);
  const activeInstance = authFlow?.instanceId;
  const activeId = authFlow?.flowId;
  const pending = ['starting', 'waiting', 'verifying'].includes(authFlow?.phase ?? '');
  useEffect(() => {
    if (!open || observer || !canManageProviders || !activeInstance || !pending || busyId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function readNext() {
      try {
        const state = await api.t3ProviderAuthSnapshot(activeInstance!);
        if (stopped) return;
        if (!activeId || !state.flowId || activeId === state.flowId) {
          setAuthFlow(state);
          if (state.phase === 'succeeded') refreshOverview.current();
        }
      } catch (error) {
        if (!stopped) setErrorMsg(formatErr(error));
      }
      if (!stopped) timer = setTimeout(readNext, 2000);
    }
    timer = setTimeout(readNext, 1000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [open, observer, canManageProviders, activeInstance, activeId, pending, busyId, formatErr]);

  const handleRefresh = useCallback(async () => {
    setErrorMsg(null);
    setRefreshing(true);
    try {
      if (canManageProviders && !observer) {
        await api.t3RefreshProviders();
      }
      onRefreshOverview();
    } catch (err) {
      setErrorMsg(formatErr(err));
      onRefreshOverview();
    } finally {
      setRefreshing(false);
    }
  }, [canManageProviders, observer, onRefreshOverview, formatErr]);

  const [installing, setInstalling] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !installing) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
      timer = undefined;
      try {
        const {phase} = await api.t3ProviderInstallation(installing!, 'state');
        if (cancelled) return;
        if (['downloading','extracting','verifying'].includes(phase)) {
          timer = setTimeout(check, 1200);
          return;
        }
        if (phase !== 'succeeded') setErrorMsg(c.providersInstallFailed);
        await api.t3RefreshProviders();
        refreshOverview.current();
      } catch (error) {
        if (!cancelled) setErrorMsg(formatErr(error));
      } finally {
        if (!cancelled && !timer) setInstalling(null);
      }
    }
    const tick = () => { void check(); };
    tick();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, installing, c.providersInstallFailed, formatErr]);

  const installProvider = async (id: string) => {
    setBusyId(id);
    setErrorMsg(null);
    try {
      const state = await api.t3ProviderInstallation(id, 'start');
      if (state.phase === 'succeeded') await handleRefresh();
      else if (['failed','cancelled'].includes(state.phase)) setErrorMsg(c.providersInstallFailed);
      else setInstalling(id);
    } catch (error) { setErrorMsg(formatErr(error)); }
    finally { setBusyId(null); }
  };

  const handleStartAuth = useCallback(
    async (instanceId: string, methodId?: string) => {
      setErrorMsg(null);
      setBusyId(instanceId);
      setCallbackUrl('');
      setCredValues({});
      try {
        const state = await api.t3StartProviderAuth(instanceId, methodId ? { methodId } : {});
        setAuthFlow(state);
        if (state.phase === 'succeeded') {
          onRefreshOverview();
        }
      } catch (err) {
        setErrorMsg(formatErr(err));
      } finally {
        setBusyId(null);
      }
    },
    [formatErr, onRefreshOverview],
  );

  const handleCompleteCallback = useCallback(async () => {
    if (!authFlow?.flowId || !callbackUrl.trim()) return;
    setErrorMsg(null);
    setBusyId(authFlow.instanceId);
    try {
      const state = await api.t3CompleteProviderAuth(authFlow.instanceId, {
        flowId: authFlow.flowId,
        callbackUrl: callbackUrl.trim(),
      });
      setAuthFlow(state);
      setCallbackUrl('');
      if (state.phase === 'succeeded') {
        await api.t3RefreshProviders().catch(() => undefined);
        onRefreshOverview();
      }
    } catch (err) {
      setErrorMsg(formatErr(err));
    } finally {
      setBusyId(null);
    }
  }, [authFlow, callbackUrl, formatErr, onRefreshOverview]);

  const acceptBrowserFlow = async () => {
    const interaction = authFlow?.interaction;
    if (!authFlow?.flowId || interaction?.type !== 'browser' || !interaction.requiresConsent) return;
    setBusyId(authFlow.instanceId);
    try {
      setAuthFlow(await api.t3RespondProviderAuth(authFlow.instanceId, {
        flowId: authFlow.flowId, interactionId: interaction.id, response: {type:'browser', action:'accept'},
      }));
    } catch (error) { setErrorMsg(formatErr(error)); }
    finally { setBusyId(null); }
  };

  const submitTerminalAnswer = async (form: HTMLFormElement) => {
    const interaction = authFlow?.interaction;
    if (!authFlow?.flowId || interaction?.type !== 'terminal') return;
    const value = new FormData(form).get('reply');
    if (typeof value !== 'string') return;
    form.reset();
    setBusyId(authFlow.instanceId);
    try {
      const state = await api.t3RespondProviderAuth(authFlow.instanceId, {
        flowId: authFlow.flowId, interactionId: interaction.id, response: {type:'terminal', data:value + '\r'},
      });
      setAuthFlow(state);
      if (state.phase === 'succeeded') onRefreshOverview();
    } catch (error) { setErrorMsg(formatErr(error)); }
    finally { setBusyId(null); }
  };

  const handleSubmitCredentials = useCallback(async () => {
    if (!authFlow?.flowId || authFlow.interaction?.type !== 'credentials') return;
    setErrorMsg(null);
    setBusyId(authFlow.instanceId);
    try {
      const state = await api.t3RespondProviderAuth(authFlow.instanceId, {
        flowId: authFlow.flowId,
        interactionId: authFlow.interaction.id,
        response: { type: 'credentials', values: credValues },
      });
      setCredValues({});
      setAuthFlow(state);
      if (state.phase === 'succeeded') {
        await api.t3RefreshProviders().catch(() => undefined);
        onRefreshOverview();
      }
    } catch (err) {
      setErrorMsg(formatErr(err));
    } finally {
      setBusyId(null);
    }
  }, [authFlow, credValues, formatErr, onRefreshOverview]);

  const handleCancelFlow = useCallback(async () => {
    if (!authFlow) return;
    const { instanceId, flowId } = authFlow;
    setAuthFlow(null);
    setCallbackUrl('');
    setCredValues({});
    if (flowId) {
      await api.t3CancelProviderAuth(instanceId, { flowId }).catch(() => undefined);
    }
  }, [authFlow]);

  const handleLogout = useCallback(
    async (instanceId: string) => {
      setErrorMsg(null);
      setBusyId(instanceId);
      try {
        await api.t3LogoutProviderAuth(instanceId);
        if (authFlow?.instanceId === instanceId) setAuthFlow(null);
        await api.t3RefreshProviders().catch(() => undefined);
        onRefreshOverview();
      } catch (err) {
        setErrorMsg(formatErr(err));
      } finally {
        setBusyId(null);
      }
    },
    [authFlow?.instanceId, formatErr, onRefreshOverview],
  );

  const copyDeviceCode = useCallback((code: string) => {
    void navigator.clipboard?.writeText(code).then(
      () => {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 1800);
      },
      () => undefined,
    );
  }, []);

  if (!open) return null;

  return (
    <Dialog open={open} onClose={() => { setCredValues({}); setCallbackUrl(''); onClose(); }} title={c.providersTitle} size="md">
      <div className="t3providers" data-t3-providers-dialog>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            paddingBottom: '12px',
            borderBottom: '1px solid var(--line)',
            flexWrap: 'wrap',
          }}
        >
          <p className="t3view__state-text" style={{ margin: 0 }}>
            {c.providersSubtitle}
          </p>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <a
              href={settingsUrlFor()}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn--secondary btn--sm"
              data-t3-providers-open-native
            >
              <ExternalLink size={13} aria-hidden="true" />
              {c.providersOpenInT3}
            </a>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
              data-t3-providers-refresh
            >
              <RefreshCw size={13} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
              {refreshing ? c.providersRefreshing : c.providersRefresh}
            </button>
          </div>
        </div>

        {!canManageProviders && !observer ? (
          <p
            className="t3view__state-text"
            role="status"
            style={{ margin: '12px 0 0', paddingBottom: '12px', borderBottom: '1px solid var(--line)' }}
            data-t3-providers-scope-warning
          >
            {c.providersScopeMissing}
          </p>
        ) : null}

        {errorMsg ? (
          <p
            className="t3view__state-text"
            role="alert"
            style={{ margin: '12px 0 0', color: 'var(--danger, var(--text))' }}
            data-t3-providers-error
          >
            {errorMsg}
          </p>
        ) : null}

        {providers.length === 0 ? (
          <p className="t3view__state-text" style={{ margin: '16px 0' }}>
            {c.providersEmpty}
          </p>
        ) : (
          <div role="list" style={{ marginTop: '4px' }}>
            {providers.map((provider, idx) => {
              const ready = isProviderReady(provider);
              const isBusy = busyId === provider.id;
              const activeHere = authFlow?.instanceId === provider.id ? authFlow : null;
              const statusText = !provider.enabled
                ? c.providersStatusDisabled
                : ready
                  ? c.providersStatusReady
                  : c.providersStatusNeedsAuth;
              const authUrl =
                activeHere?.authorizationUrl ??
                (activeHere?.interaction?.type === 'browser' || activeHere?.interaction?.type === 'deviceCode'
                  ? activeHere.interaction.url
                  : null);

              return (
                <div
                  key={provider.id}
                  role="listitem"
                  data-t3-provider-row={provider.id}
                  style={{
                    padding: '12px 0',
                    borderTop: idx === 0 ? 'none' : '1px solid var(--line)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                      <ProviderGlyph provider={toGlyph(provider.provider)} size={16} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 500, fontSize: '14px', lineHeight: 1.35 }}>
                          {provider.label}
                          {provider.version ? (
                            <span style={{ marginLeft: '8px', opacity: 0.6, fontWeight: 400, fontSize: '12px' }}>
                              v{provider.version}
                            </span>
                          ) : null}
                        </div>
                        <div style={{ fontSize: '12px', opacity: 0.72, marginTop: '2px' }}>
                          {statusText}
                          {' · '}
                          {c.providersModelsCount(provider.models.length)}
                          {provider.account ? ` · ${provider.account}` : ''}
                          {provider.message ? ` · ${provider.message}` : ''}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {canManageProviders && !observer ? (
                        <>
                          {provider.canInstall && provider.installed === false ? (
                            <button type="button" className="btn btn--primary btn--sm" disabled={Boolean(installing) || isBusy}
                              data-t3-provider-install={provider.id} onClick={() => void installProvider(provider.id)}>
                              {installing === provider.id ? c.providersInstalling : c.providersInstall}
                            </button>
                          ) : provider.canAuthenticate === false ? (
                            provider.provider === 'claude' && !isProviderReady(provider) ? (
                              <a href="https://code.claude.com/docs/en/setup" target="_blank" rel="noopener noreferrer">
                                {provider.installed === false ? c.providersInstall : c.providersClaudeLogin}
                              </a>
                            ) : null
                          ) : (
                          <button
                            type="button"
                            className={ready ? 'btn btn--secondary btn--sm' : 'btn btn--primary btn--sm'}
                            disabled={isBusy}
                            onClick={() => void handleStartAuth(provider.id)}
                            data-t3-provider-connect={provider.id}
                          >
                            {isBusy ? (
                              <LoaderCircle size={13} className="spin" aria-hidden="true" />
                            ) : (
                              <PlugZap size={13} aria-hidden="true" />
                            )}
                            {isBusy ? c.providersConnecting : c.providersConnect}
                          </button>
                          )}
                          {ready ? (
                            <button
                              type="button"
                              className="btn btn--secondary btn--sm"
                              disabled={isBusy}
                              onClick={() => void handleLogout(provider.id)}
                              data-t3-provider-logout={provider.id}
                              title={c.providersDisconnect}
                            >
                              <LogOut size={13} aria-hidden="true" />
                              {c.providersDisconnect}
                            </button>
                          ) : null}
                        </>
                      ) : (
                        <a
                          href={settingsUrlFor(provider.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn--secondary btn--sm"
                        >
                          <ExternalLink size={13} aria-hidden="true" />
                          {c.providersOpenInT3}
                        </a>
                      )}
                    </div>
                  </div>

                  {activeHere ? (
                    <div
                      data-t3-provider-auth-flow={provider.id}
                      style={{
                        marginTop: '10px',
                        paddingTop: '10px',
                        paddingLeft: '26px',
                        borderTop: '1px solid var(--line)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      {activeHere.message ? (
                        <p className="t3view__state-text" style={{ margin: 0 }}>
                          {activeHere.message}
                        </p>
                      ) : null}

                      {activeHere.methods && activeHere.methods.length > 0 && !authUrl && !activeHere.interaction ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          {activeHere.methods.map(method => (
                            <button
                              key={method.id}
                              type="button"
                              className="btn btn--secondary btn--sm"
                              disabled={isBusy}
                              onClick={() => void handleStartAuth(provider.id, method.id)}
                            >
                              {method.name}
                            </button>
                          ))}
                        </div>
                      ) : null}

                      {activeHere.interaction?.type === 'deviceCode' ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '12px', opacity: 0.72 }}>{c.providersDeviceCodeLabel}:</span>
                          <code style={{ fontFamily: 'var(--font-mono)', fontSize: '14px', fontWeight: 600 }}>
                            {activeHere.interaction.userCode}
                          </code>
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            onClick={() => copyDeviceCode(activeHere.interaction!.type === 'deviceCode' ? activeHere.interaction!.userCode : '')}
                          >
                            {copiedCode ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                            {copiedCode ? c.copied : c.copyCommand}
                          </button>
                        </div>
                      ) : null}

                      {authUrl ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <a
                            href={authUrl}
                            onClick={() => void acceptBrowserFlow()}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn--primary btn--sm"
                            data-t3-provider-auth-url={provider.id}
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                            {c.providersOpenOfficialFlow}
                          </a>
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            disabled={refreshing}
                            onClick={() => void handleRefresh()}
                          >
                            <RefreshCw size={13} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
                            {c.providersRefresh}
                          </button>
                        </div>
                      ) : null}

                      {activeHere.interaction?.type === 'browser' && activeHere.interaction.acceptsCallback && activeHere.flowId ? (
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          <input
                            type="url"
                            value={callbackUrl}
                            onChange={e => setCallbackUrl(e.target.value)}
                            placeholder={c.providersCallbackPlaceholder}
                            aria-label={c.providersCallbackPlaceholder}
                            style={{ flex: '1 1 240px', minHeight: '36px', fontSize: '14px' }}
                          />
                          <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            disabled={isBusy || !callbackUrl.trim()}
                            onClick={() => void handleCompleteCallback()}
                          >
                            {c.providersCompleteSignIn}
                          </button>
                        </div>
                      ) : null}

                      {activeHere.interaction?.type === 'credentials' && activeHere.flowId ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {activeHere.interaction.fields.map(field => (
                            <label key={field.name} style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px' }}>
                              <span>{field.label}</span>
                              <input
                                type={field.secret ? 'password' : 'text'}
                                autoComplete="off"
                                value={credValues[field.name] ?? ''}
                                onChange={e => setCredValues(prev => ({ ...prev, [field.name]: e.target.value }))}
                                style={{ minHeight: '36px', fontSize: '14px' }}
                              />
                            </label>
                          ))}
                          <div>
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              disabled={isBusy}
                              onClick={() => void handleSubmitCredentials()}
                            >
                              {c.providersCompleteSignIn}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {activeHere.interaction?.type === 'terminal' ? (
                        <form key={activeHere.interaction.id} onSubmit={event => {
                          event.preventDefault();
                          void submitTerminalAnswer(event.currentTarget);
                        }}>
                          <pre style={{whiteSpace:'pre-wrap', overflowWrap:'anywhere'}}>{activeHere.interaction.output}</pre>
                          <label>{c.providersTerminalReply} <input name="reply" type="password" autoComplete="off" maxLength={3999} /></label>
                          <button type="submit" className="btn btn--secondary btn--sm" disabled={isBusy}>{c.providersSendReply}</button>
                        </form>
                      ) : null}
                      {!authUrl && !activeHere.interaction && activeHere.phase === 'waiting' ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '12px', opacity: 0.78 }}>{c.providersNativeRequired}</span>
                          <a
                            href={activeHere.nativeSettingsUrl ?? settingsUrlFor(provider.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn--secondary btn--sm"
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                            {c.providersOpenInT3}
                          </a>
                        </div>
                      ) : null}

                      <div>
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          onClick={() => void handleCancelFlow()}
                        >
                          {c.providersCancelFlow}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
