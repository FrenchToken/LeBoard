#!/usr/bin/env node
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

function parseArgs(argv) {
  const args = {
    output: '.env.production',
    publicOrigin: '',
    clientId: '',
    clientSecret: '',
    redirectUri: '',
    dataDir: '/data',
    port: '47831',
    trustProxy: '1',
    nonInteractive: false,
    verify: false,
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    const next = () => argv[++i] ?? '';
    if (token === '--output' || token === '-o') args.output = next();
    else if (token === '--public-origin') args.publicOrigin = next();
    else if (token === '--client-id') args.clientId = next();
    else if (token === '--client-secret') args.clientSecret = next();
    else if (token === '--redirect-uri') args.redirectUri = next();
    else if (token === '--data-dir') args.dataDir = next();
    else if (token === '--port') args.port = next();
    else if (token === '--trust-proxy') args.trustProxy = next();
    else if (token === '--non-interactive') args.nonInteractive = true;
    else if (token === '--verify') args.verify = true;
    else if (token === '--force') args.force = true;
    else if (token === '--help' || token === '-h') {
      console.log(`La Régie — Google OAuth & Multi-Tenant Setup Helper

Usage:
  node scripts/setup-google-oauth.mjs [options]

Options:
  --output, -o <path>         Output env file (default: .env.production)
  --public-origin <url>       Public HTTPS origin (e.g. https://board.example.com)
  --client-id <id>            Google OAuth 2.0 Client ID
  --client-secret <secret>    Google OAuth 2.0 Client Secret
  --redirect-uri <url>        Optional explicit callback URL
  --data-dir <path>           Persistent data directory (default: /data)
  --port <number>             Server port (default: 47831)
  --trust-proxy <0|1>         Trust X-Forwarded-* headers behind TLS proxy (default: 1)
  --non-interactive           Fail instead of prompting if required fields are missing
  --verify                    Validate an existing env file without modifying it
  --force                     Overwrite existing output file without prompting
`);
      process.exit(0);
    }
  }
  return args;
}

function parseEnvFile(filePath) {
  const out = {};
  const raw = readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function validateConfig(cfg) {
  const errors = [];
  const warnings = [];

  let parsedOrigin = null;
  if (!cfg.publicOrigin) {
    errors.push('MB_PUBLIC_ORIGIN is required (e.g. https://board.example.com).');
  } else {
    try {
      parsedOrigin = new URL(cfg.publicOrigin);
      if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
        errors.push('MB_PUBLIC_ORIGIN must use https:// (or http:// for local testing).');
      } else if (parsedOrigin.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(parsedOrigin.hostname)) {
        warnings.push('MB_PUBLIC_ORIGIN is not HTTPS. Production Google OAuth requires HTTPS so Secure cookies work.');
      }
      if (parsedOrigin.pathname !== '/' && parsedOrigin.pathname !== '') {
        warnings.push(`MB_PUBLIC_ORIGIN will be normalized to its origin: ${parsedOrigin.origin}`);
      }
    } catch {
      errors.push(`MB_PUBLIC_ORIGIN is not a valid URL: ${cfg.publicOrigin}`);
    }
  }

  const normalizedOrigin = parsedOrigin ? parsedOrigin.origin : '';
  const expectedCallback = normalizedOrigin ? `${normalizedOrigin}/api/auth/google/callback` : '';
  const redirectUri = (cfg.redirectUri || expectedCallback).trim();

  if (redirectUri) {
    try {
      const parsedCb = new URL(redirectUri);
      if (parsedOrigin && parsedCb.origin !== parsedOrigin.origin) {
        errors.push(`MB_GOOGLE_REDIRECT_URI origin (${parsedCb.origin}) must match MB_PUBLIC_ORIGIN (${parsedOrigin.origin}).`);
      }
      if (parsedCb.pathname !== '/api/auth/google/callback') {
        errors.push(`MB_GOOGLE_REDIRECT_URI path must be /api/auth/google/callback (got ${parsedCb.pathname}).`);
      }
    } catch {
      errors.push(`MB_GOOGLE_REDIRECT_URI is not a valid URL: ${redirectUri}`);
    }
  }

  if (!cfg.clientId || cfg.clientId.includes('your-client-id')) {
    errors.push('MB_GOOGLE_CLIENT_ID is required.');
  } else if (!cfg.clientId.endsWith('.apps.googleusercontent.com')) {
    warnings.push('MB_GOOGLE_CLIENT_ID does not end with .apps.googleusercontent.com — double-check Google Cloud Console.');
  }

  if (!cfg.clientSecret || cfg.clientSecret.includes('your-client-secret') || cfg.clientSecret.length < 12) {
    errors.push('MB_GOOGLE_CLIENT_SECRET is required and must be a real Google OAuth client secret.');
  }

  const portNum = Number(cfg.port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    errors.push(`PORT must be a valid TCP port (got ${cfg.port}).`);
  }

  if (cfg.devAuth === '1' || cfg.devAuth === 'true') {
    warnings.push('MB_DEV_AUTH is enabled! Always set MB_DEV_AUTH=0 in public production deployments.');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    normalizedOrigin,
    redirectUri,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outPath = resolve(process.cwd(), args.output);

  if (args.verify) {
    if (!existsSync(outPath)) {
      console.error(`Error: file not found: ${outPath}`);
      process.exit(1);
    }
    const env = parseEnvFile(outPath);
    const result = validateConfig({
      publicOrigin: env.MB_PUBLIC_ORIGIN ?? '',
      clientId: env.MB_GOOGLE_CLIENT_ID ?? env.GOOGLE_CLIENT_ID ?? '',
      clientSecret: env.MB_GOOGLE_CLIENT_SECRET ?? env.GOOGLE_CLIENT_SECRET ?? '',
      redirectUri: env.MB_GOOGLE_REDIRECT_URI ?? env.GOOGLE_REDIRECT_URI ?? '',
      port: env.PORT ?? '47831',
      devAuth: env.MB_DEV_AUTH ?? '0',
    });
    for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
    if (!result.ok) {
      for (const err of result.errors) console.error(`Error: ${err}`);
      process.exit(1);
    }
    console.log(`OK: ${outPath} is valid for multi-tenant Google OAuth.`);
    console.log(`  Authorized JavaScript origin: ${result.normalizedOrigin}`);
    console.log(`  Authorized redirect URI:      ${result.redirectUri}`);
    return;
  }

  let publicOrigin = args.publicOrigin || process.env.MB_PUBLIC_ORIGIN || '';
  let clientId = args.clientId || process.env.MB_GOOGLE_CLIENT_ID || '';
  let clientSecret = args.clientSecret || process.env.MB_GOOGLE_CLIENT_SECRET || '';
  let redirectUri = args.redirectUri || process.env.MB_GOOGLE_REDIRECT_URI || '';
  let dataDir = args.dataDir || process.env.MASTER_BOARD_DATA_DIR || '/data';
  let port = args.port || process.env.PORT || '47831';
  let trustProxy = args.trustProxy || process.env.MB_TRUST_PROXY || '1';

  if (!args.nonInteractive) {
    const rl = createInterface({ input, output });
    try {
      console.log('La Régie — Production Google OAuth Setup\n');
      if (!publicOrigin) {
        publicOrigin = (await rl.question('Public HTTPS origin (e.g. https://board.example.com): ')).trim();
      }
      if (!clientId) {
        clientId = (await rl.question('Google OAuth Client ID (*.apps.googleusercontent.com): ')).trim();
      }
      if (!clientSecret) {
        clientSecret = (await rl.question('Google OAuth Client Secret: ')).trim();
      }
      const proxyAns = (await rl.question(`Running behind HTTPS reverse proxy? [Y/n] `)).trim().toLowerCase();
      trustProxy = proxyAns === 'n' || proxyAns === 'no' ? '0' : '1';
      if (existsSync(outPath) && !args.force) {
        const overwrite = (await rl.question(`${args.output} already exists. Overwrite? [y/N] `)).trim().toLowerCase();
        if (overwrite !== 'y' && overwrite !== 'yes') {
          console.log('Aborted without modifying existing file.');
          process.exit(0);
        }
      }
    } finally {
      rl.close();
    }
  } else if (existsSync(outPath) && !args.force) {
    console.error(`Error: ${outPath} already exists. Pass --force to overwrite.`);
    process.exit(1);
  }

  const check = validateConfig({
    publicOrigin,
    clientId,
    clientSecret,
    redirectUri,
    port,
    devAuth: '0',
  });

  for (const warning of check.warnings) console.warn(`Warning: ${warning}`);
  if (!check.ok) {
    for (const err of check.errors) console.error(`Error: ${err}`);
    process.exit(1);
  }

  const content = [
    '# Generated by scripts/setup-google-oauth.mjs — keep private (mode 0600).',
    'MB_AUTH_MODE=oauth',
    'MB_DEV_AUTH=0',
    'MB_HOST=0.0.0.0',
    `PORT=${port}`,
    `MASTER_BOARD_DATA_DIR=${dataDir}`,
    `MB_PUBLIC_ORIGIN=${check.normalizedOrigin}`,
    'MB_ALLOWED_ORIGINS=',
    `MB_TRUST_PROXY=${trustProxy === '0' ? '0' : '1'}`,
    `MB_GOOGLE_CLIENT_ID=${clientId}`,
    `MB_GOOGLE_CLIENT_SECRET=${clientSecret}`,
    `MB_GOOGLE_REDIRECT_URI=${check.redirectUri}`,
    '',
  ].join('\n');

  writeFileSync(outPath, content, { mode: 0o600 });
  try { chmodSync(outPath, 0o600); } catch { /* noop */ }

  console.log(`\nWrote ${outPath} (mode 0600).`);
  console.log('\nVerify these exact values in Google Cloud Console → Credentials → OAuth 2.0 Client:');
  console.log(`  Authorized JavaScript origin: ${check.normalizedOrigin}`);
  console.log(`  Authorized redirect URI:      ${check.redirectUri}`);
  console.log('\nNext step: docker compose up -d --build');
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
