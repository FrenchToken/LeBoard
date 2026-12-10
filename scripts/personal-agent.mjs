#!/usr/bin/env node
// Local control of a Board role from a terminal. Uses the local-program path of the /api guard:
// no Origin header, x-master-board-action: local. Role messages stay browser-only.
// Usage: node scripts/personal-agent.mjs mode <coach|tutor|editor> <managed|manual> [--port 47831]
import { randomUUID } from 'node:crypto';
import { boardPort } from './board-port.mjs';

const args = process.argv.slice(2), portAt = args.indexOf('--port');
const port = portAt >= 0 ? Number(args[portAt + 1]) : boardPort();
const [command, role, mode] = args.filter((_, i) => portAt < 0 || (i !== portAt && i !== portAt + 1));
if (command !== 'mode' || !['coach', 'tutor', 'editor'].includes(role) || !['managed', 'manual'].includes(mode) || !Number.isInteger(port)) {
  console.error('Usage: node scripts/personal-agent.mjs mode <coach|tutor|editor> <managed|manual> [--port 47831]');
  process.exit(2);
}
const response = await fetch(`http://127.0.0.1:${port}/api/personal-agents/${role}/mode`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-master-board-action': 'local' },
  body: JSON.stringify({ mode, requestId: randomUUID() }),
});
const body = await response.json().catch(() => ({}));
if (!response.ok) { console.error(`Refused (${response.status}): ${body.code ?? body.error ?? 'unknown error'}`); process.exit(1); }
console.log(`${role}: mode ${body.mode}, status ${body.status}`);
