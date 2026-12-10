import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AnswerSchema, AttentionError } from './attention';
import { recordInboxLearningSignal } from './inbox-compiler';
import type { BoardService } from './service';
import type { InboxSendResult } from '../shared/inbox-send';

const schema = z.object({ requestId: z.string().uuid(), answers: z.array(z.object({ id: z.string().min(1).max(200), input: AnswerSchema }).strict()).max(100), comments: z.boolean().optional() }).strict()
  .refine(input => new Set(input.answers.map(answer => answer.id)).size === input.answers.length, 'One answer per card.');
/** One explicit send. A card conflict keeps that draft; the other cards commit. No transport runs inside this transaction. */
export async function sendInbox(service: BoardService, raw: unknown): Promise<InboxSendResult> {
  const input = schema.parse(raw), db = service.store.db;
  db.exec('CREATE TABLE IF NOT EXISTS inbox_sends(id TEXT PRIMARY KEY, hash TEXT NOT NULL, payload TEXT NOT NULL)');
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const prior = () => db.prepare('SELECT hash,payload FROM inbox_sends WHERE id=?').get(input.requestId) as { hash: string; payload: string } | undefined;
  const replay = (row: NonNullable<ReturnType<typeof prior>>) => { if (row.hash !== hash) throw new AttentionError('ANSWER_CONFLICT'); return JSON.parse(row.payload) as InboxSendResult; };
  const old = prior(); if (old) { const result = replay(old); if (input.comments) await service.noteOutbox.send(input.requestId); return result; }
  const packets = await service.noteOutbox.forAnswers();
  const result: InboxSendResult = { answers: [] };
  db.exec('BEGIN IMMEDIATE');
  try {
    const repeated = prior(); if (repeated) { db.exec('COMMIT'); return replay(repeated); }
    const saved = [];
    for (const item of input.answers) {
      try { const request = service.attention.answer(item.id, item.input); result.answers.push({ id: item.id, request }); saved.push(request); }
      catch (error) { if (!(error instanceof AttentionError)) throw error; result.answers.push({ id: item.id, error: error.code, status: error.status }); }
    }
    service.questionAnswers.bundleInTransaction(saved, (leader, target) => service.noteOutbox.attachInTransaction(leader, target, packets));
    db.prepare('INSERT INTO inbox_sends VALUES(?,?,?)').run(input.requestId, hash, JSON.stringify(result));
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  // The note-only remainder uses the existing one-message-per-agent outbox, with its own durable identity.
  if (input.comments) await service.noteOutbox.send(input.requestId);
  // Closed-loop learning signal: update learner profile + living Wiki on prediction answers or confusion signals.
  for (const row of result.answers) {
    if (!row.request) continue;
    const doc = row.request.document;
    const answerText = row.request.answer?.text ?? '';
    const isPrediction = doc?.format === 'predict' || doc?.purpose === 'practice';
    const hasConfusion = /\b(pas\s+compris|comprends?\s+rien|trop\s+dense|jargon|moche|illisible|confus|unclear|confusing)\b/i.test(answerText);
    if (!isPrediction && !hasConfusion) continue;
    try {
      recordInboxLearningSignal(
        {
          cardId: row.request.id,
          concepts: doc?.concepts ?? [],
          signalKind: hasConfusion ? 'confusion-answer' : 'prediction-answer',
          userWords: answerText || row.request.answer?.choice || '',
          cardTitle: doc?.title ?? row.request.text?.slice(0, 80) ?? null,
        },
        {
          wikiRoot: service.knowledgeIndex.roots().wikiRoot,
          recordErrorBook: (e) => service.errorBook.record(e),
          recordFsrs: (r) => { service.fsrs.recordReview(r as Parameters<typeof service.fsrs.recordReview>[0]); },
        },
      );
    } catch { /* Never block Inbox delivery on learning signal write. */ }
  }
  return { answers: result.answers.map(row => row.request ? { ...row, request: service.decorateAnswer(service.attention.get(row.id)) } : row) };
}
