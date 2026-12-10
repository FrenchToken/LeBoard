// Crisp inline SVG brand marks for MCP integrations and AI clients.
// Zero external URLs, works offline, adapts cleanly to light and dark editorial surfaces.

import { Globe, Terminal, Wrench } from 'lucide-react';
import type { McpExportClientId } from '../../shared/mcp-connectors';

interface BrandStyle {
  bg: string;
  fg: string;
  border: string;
}

const BRAND_STYLES: Record<string, BrandStyle> = {
  github: { bg: 'rgba(139, 148, 158, 0.14)', fg: '#e6edf3', border: 'rgba(139, 148, 158, 0.28)' },
  linear: { bg: 'rgba(94, 106, 210, 0.16)', fg: '#818cf8', border: 'rgba(94, 106, 210, 0.34)' },
  notion: { bg: 'rgba(148, 163, 184, 0.14)', fg: 'currentColor', border: 'rgba(148, 163, 184, 0.28)' },
  'google-drive': { bg: 'rgba(52, 168, 83, 0.13)', fg: '#34a853', border: 'rgba(52, 168, 83, 0.28)' },
  slack: { bg: 'rgba(224, 30, 90, 0.13)', fg: '#e01e5a', border: 'rgba(224, 30, 90, 0.28)' },
  figma: { bg: 'rgba(162, 89, 255, 0.14)', fg: '#a259ff', border: 'rgba(162, 89, 255, 0.30)' },
  sentry: { bg: 'rgba(108, 95, 199, 0.15)', fg: '#8b7ce8', border: 'rgba(108, 95, 199, 0.30)' },
  supabase: { bg: 'rgba(62, 207, 142, 0.14)', fg: '#3ecf8e', border: 'rgba(62, 207, 142, 0.30)' },
  stripe: { bg: 'rgba(99, 91, 255, 0.15)', fg: '#7a73ff', border: 'rgba(99, 91, 255, 0.32)' },
  postgres: { bg: 'rgba(51, 103, 145, 0.18)', fg: '#5b9bd5', border: 'rgba(51, 103, 145, 0.34)' },
  playwright: { bg: 'rgba(46, 173, 51, 0.14)', fg: '#45ba4b', border: 'rgba(46, 173, 51, 0.30)' },
  filesystem: { bg: 'rgba(245, 158, 11, 0.14)', fg: '#f59e0b', border: 'rgba(245, 158, 11, 0.28)' },
  'custom-http': { bg: 'rgba(14, 165, 233, 0.14)', fg: '#38bdf8', border: 'rgba(14, 165, 233, 0.28)' },
  'custom-stdio': { bg: 'rgba(217, 119, 87, 0.15)', fg: '#d97757', border: 'rgba(217, 119, 87, 0.30)' },
};

function inferPresetKey(presetId?: string | null, name?: string | null, transport?: 'http' | 'stdio'): string {
  const raw = (presetId || name || '').toLowerCase();
  if (raw.includes('github')) return 'github';
  if (raw.includes('linear')) return 'linear';
  if (raw.includes('notion')) return 'notion';
  if (raw.includes('google') || raw.includes('drive')) return 'google-drive';
  if (raw.includes('slack')) return 'slack';
  if (raw.includes('figma')) return 'figma';
  if (raw.includes('sentry')) return 'sentry';
  if (raw.includes('supabase')) return 'supabase';
  if (raw.includes('stripe')) return 'stripe';
  if (raw.includes('postgres') || raw.includes('pg') || raw.includes('sql')) return 'postgres';
  if (raw.includes('playwright')) return 'playwright';
  if (raw.includes('filesystem') || raw.includes('file')) return 'filesystem';
  if (raw.includes('stdio') || transport === 'stdio') return 'custom-stdio';
  return 'custom-http';
}

function renderPresetSvg(key: string, size: number) {
  switch (key) {
    case 'github':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 2C6.475 2 2 6.475 2 12c0 4.425 2.862 8.163 6.838 9.488.5.087.687-.213.687-.476 0-.237-.013-1.024-.013-1.862-2.512.463-3.162-.612-3.362-1.175-.113-.288-.6-1.175-1.025-1.413-.35-.187-.85-.65-.013-.662.788-.013 1.35.725 1.538 1.025.9 1.512 2.337 1.087 2.912.825.088-.65.35-1.087.638-1.337-2.225-.25-4.55-1.113-4.55-4.938 0-1.088.387-1.987 1.025-2.688-.1-.25-.45-1.275.1-2.65 0 0 .837-.262 2.75 1.026a9.28 9.28 0 0 1 2.5-.338c.85 0 1.7.112 2.5.337 1.912-1.3 2.75-1.024 2.75-1.024.55 1.375.2 2.4.1 2.65.637.7 1.025 1.587 1.025 2.687 0 3.838-2.337 4.688-4.562 4.938.362.312.675.912.675 1.85 0 1.337-.013 2.412-.013 2.75 0 .262.188.574.688.474A10.016 10.016 0 0 0 22 12c0-5.525-4.475-10-10-10z" />
        </svg>
      );
    case 'linear':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M2.88 13.73a9.52 9.52 0 0 0 7.39 7.39L2.88 13.73Zm-.4-2.85 10.64 10.64c.74-.1 1.46-.29 2.13-.57L3.05 8.75c-.28.67-.47 1.39-.57 2.13Zm1.66-4.12 13.1 13.1c.5-.33.97-.7 1.4-1.12L5.26 5.36c-.42.43-.79.9-1.12 1.4Zm2.65-2.63 13.08 13.08a9.5 9.5 0 0 0-13.08-13.08Z" />
        </svg>
      );
    case 'notion':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" rx="3.2" stroke="currentColor" strokeWidth="1.8" />
          <path d="M8.5 16.5V7.5h1.8l4.1 5.9V7.5h1.6v9h-1.7l-4.2-6v6H8.5Z" fill="currentColor" />
        </svg>
      );
    case 'google-drive':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M8.4 4h7.2l6.1 10.6-3.6 5.4H5.9L2.3 14.6 8.4 4Z" stroke="none" fill="none" />
          <path d="M8.3 4.2h7.4l6 10.4h-7.4L8.3 4.2Z" fill="#fbbc04" />
          <path d="M2.3 14.6 8.3 4.2l3.7 6.4-6 10.2-3.7-6.2Z" fill="#34a853" />
          <path d="M6 20.8h12.1l3.6-6.2H9.6L6 20.8Z" fill="#4285f4" />
        </svg>
      );
    case 'slack':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M6.2 14.4a1.9 1.9 0 1 1-1.9-1.9h1.9v1.9Zm1 0a1.9 1.9 0 1 1 3.8 0v4.8a1.9 1.9 0 1 1-3.8 0v-4.8Z" fill="#e01e5a" />
          <path d="M9.1 6.2a1.9 1.9 0 1 1 1.9-1.9v1.9H9.1Zm0 1a1.9 1.9 0 1 1 0 3.8H4.3a1.9 1.9 0 1 1 0-3.8h4.8Z" fill="#36c5f0" />
          <path d="M17.3 9.1a1.9 1.9 0 1 1 1.9 1.9h-1.9V9.1Zm-1 0a1.9 1.9 0 1 1-3.8 0V4.3a1.9 1.9 0 1 1 3.8 0v4.8Z" fill="#2eb67d" />
          <path d="M14.4 17.3a1.9 1.9 0 1 1-1.9 1.9v-1.9h1.9Zm0-1a1.9 1.9 0 1 1 0-3.8h4.8a1.9 1.9 0 1 1 0 3.8h-4.8Z" fill="#ecb22e" />
        </svg>
      );
    case 'figma':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M9 3h3v6H9a3 3 0 0 1 0-6Z" fill="#f24e1e" />
          <path d="M12 3h3a3 3 0 0 1 0 6h-3V3Z" fill="#ff7262" />
          <path d="M9 9h3v6H9a3 3 0 0 1 0-6Z" fill="#a259ff" />
          <circle cx="15" cy="12" r="3" fill="#1abcfe" />
          <path d="M9 15h3v3a3 3 0 1 1-3-3Z" fill="#0acf83" />
        </svg>
      );
    case 'sentry':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M13.2 4.4a1.4 1.4 0 0 0-2.4 0L3.4 17.2a1.4 1.4 0 0 0 1.2 2.1h3.5a7.3 7.3 0 0 0-1.6-4.1l1.2-2.1A9.8 9.8 0 0 1 10.6 19.3h2.8a12.3 12.3 0 0 0-4.3-8.6l1.3-2.3A14.8 14.8 0 0 1 15.9 19.3h3.5a1.4 1.4 0 0 0 1.2-2.1L13.2 4.4Z"
            fill="currentColor"
          />
        </svg>
      );
    case 'supabase':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M13.4 20.6c-.5.7-1.6.3-1.6-.6v-7.4h7.5c1.1 0 1.7 1.3 1 2.2l-6.9 5.8Z" fill="#3ecf8e" />
          <path d="M10.6 3.4c.5-.7 1.6-.3 1.6.6v7.4H4.7c-1.1 0-1.7-1.3-1-2.2l6.9-5.8Z" fill="#3ecf8e" fillOpacity="0.72" />
        </svg>
      );
    case 'stripe':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="4.5" fill="currentColor" fillOpacity="0.16" />
          <path
            d="M11.3 9.7c0-.7.6-1 1.5-1 1.3 0 2.9.4 4.1 1.1V6.3a10.4 10.4 0 0 0-4.1-.8c-3.3 0-5.5 1.7-5.5 4.6 0 4.5 6.2 3.8 6.2 5.7 0 .8-.7 1.1-1.7 1.1-1.5 0-3.4-.6-4.9-1.4v3.6c1.6.7 3.3 1 4.9 1 3.4 0 5.8-1.7 5.8-4.6 0-4.8-6.3-4-6.3-5.8Z"
            fill="currentColor"
          />
        </svg>
      );
    case 'postgres':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <ellipse cx="12" cy="6.2" rx="7.2" ry="3" stroke="currentColor" strokeWidth="1.8" />
          <path d="M4.8 6.2v11.6c0 1.66 3.22 3 7.2 3s7.2-1.34 7.2-3V6.2" stroke="currentColor" strokeWidth="1.8" />
          <path d="M4.8 12c0 1.66 3.22 3 7.2 3s7.2-1.34 7.2-3" stroke="currentColor" strokeWidth="1.6" strokeOpacity="0.7" />
        </svg>
      );
    case 'playwright':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M4 6.5c0-.8.7-1.4 1.5-1.2l5.8 1.4c.7.2 1.2.8 1.2 1.5v4.3c0 2.8-1.8 5.2-4.4 6-2.3-.8-4.1-3-4.1-5.6V6.5Z" fill="#e2574c" fillOpacity="0.9" />
          <path d="M20 7.5c0-.8-.7-1.4-1.5-1.2l-5.8 1.4c-.7.2-1.2.8-1.2 1.5v4.3c0 2.8 1.8 5.2 4.4 6 2.3-.8 4.1-3 4.1-5.6V7.5Z" fill="#45ba4b" />
        </svg>
      );
    case 'filesystem':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M3.5 7.2A2.2 2.2 0 0 1 5.7 5h4.2l2 2.2h6.4a2.2 2.2 0 0 1 2.2 2.2v7.4A2.2 2.2 0 0 1 18.3 19H5.7a2.2 2.2 0 0 1-2.2-2.2V7.2Z" stroke="currentColor" strokeWidth="1.8" fill="currentColor" fillOpacity="0.14" />
        </svg>
      );
    case 'custom-stdio':
      return <Terminal size={size - 2} aria-hidden="true" />;
    case 'custom-http':
      return <Globe size={size - 2} aria-hidden="true" />;
    default:
      return <Wrench size={size - 2} aria-hidden="true" />;
  }
}

export function McpBrandLogo({
  presetId,
  name,
  transport,
  size = 20,
  tile = true,
}: {
  presetId?: string | null;
  name?: string | null;
  transport?: 'http' | 'stdio';
  size?: number;
  tile?: boolean;
}) {
  const key = inferPresetKey(presetId, name, transport);
  const style = BRAND_STYLES[key] ?? BRAND_STYLES['custom-http'];
  const svg = renderPresetSvg(key, size);

  if (!tile) {
    return (
      <span className="mcp-brand-inline" style={{ color: style.fg }}>
        {svg}
      </span>
    );
  }

  return (
    <span
      className={`mcp-brand-tile mcp-brand-tile--${key}`}
      style={{
        background: style.bg,
        color: style.fg,
        borderColor: style.border,
      }}
      aria-hidden="true"
    >
      {svg}
    </span>
  );
}

export function McpClientLogo({ clientId, size = 15 }: { clientId: McpExportClientId; size?: number }) {
  switch (clientId) {
    case 'claude-code':
    case 'claude-desktop':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: '#d97757' }}>
          <path
            d="M12 2.5v19M2.5 12h19M5.3 5.3l13.4 13.4M18.7 5.3 5.3 18.7"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'codex':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: '#10a37f' }}>
          <polygon points="12,2.8 19.8,7.3 19.8,16.7 12,21.2 4.2,16.7 4.2,7.3" stroke="currentColor" strokeWidth="1.9" />
          <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
        </svg>
      );
    case 'cursor':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: '#60a5fa' }}>
          <path d="M12 3 20 7.6v8.8L12 21l-8-4.6V7.6L12 3Z" stroke="currentColor" strokeWidth="1.8" />
          <path d="M12 12 20 7.6M12 12v9M12 12 4 7.6" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    case 'antigravity':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: '#a78bfa' }}>
          <path d="M12 3.5 14.3 9.7 20.5 12l-6.2 2.3L12 20.5l-2.3-6.2L3.5 12l6.2-2.3L12 3.5Z" fill="currentColor" />
        </svg>
      );
  }
}
