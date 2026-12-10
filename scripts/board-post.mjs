// One POST to the local Board for the MCP tools, retried once when the Board is restarting (a service install takes under a minute).
import { setTimeout as delay } from 'node:timers/promises';

export async function boardPost(base, token, path, body, timeoutMs = 20000) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(new URL(path, base), { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      // No response at all: the Board is restarting or busy. The request is idempotent, so one retry is safe.
      if (attempt === 0) { await delay(5000); continue; }
      throw Error(`BOARD_UNREACHABLE: ${error.message}`);
    }
    const payload = await response.json();
    if (!response.ok) throw Error([payload.error ?? payload.code ?? `Board returned ${response.status}`, payload.hint].filter(Boolean).join(': '));
    return payload;
  }
}
