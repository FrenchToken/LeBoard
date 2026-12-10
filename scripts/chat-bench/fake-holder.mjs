/*
 * What a Claude Desktop process does when it ends, for tests: it appends a cost record to its conversation file, then
 * exits 0 on SIGINT and 143 on SIGTERM (measured on the real 2.1.309 binary, 2/11). No model and no real home.
 * HOLDER_IGNORE: it stays up whatever it is sent, as a process that does not let go.
 */
import { appendFileSync } from 'node:fs';

const transcript = process.env.HOLDER_TRANSCRIPT, record = process.env.HOLDER_LOG;
const end = (signal, code) => {
  if (process.env.HOLDER_IGNORE) { if (record) appendFileSync(record, `ignored ${signal}\n`); return; }
  // HOLDER_TURN: a message reached it in the last instant before the signal, so its turn had just started.
  if (transcript && process.env.HOLDER_TURN) appendFileSync(transcript, `${JSON.stringify({ type: 'user', sessionId: process.env.HOLDER_SESSION, timestamp: new Date().toISOString() })}\n`);
  if (transcript) appendFileSync(transcript, `${JSON.stringify({ type: 'cost-state', sessionId: process.env.HOLDER_SESSION })}\n`);
  if (record) appendFileSync(record, `${signal} ${code}\n`);
  process.exit(code);
};
process.on('SIGINT', () => end('SIGINT', 0));
process.on('SIGTERM', () => end('SIGTERM', 143));
setInterval(() => undefined, 1000);
process.stdout.write('ready\n');
