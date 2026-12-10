import type {Context, Hono} from 'hono';
import {z} from 'zod';
import type {BoardService} from './service';
import {KnowledgeChangeQuerySchema,KnowledgeActivityQuerySchema} from './knowledge-changes';
import {libraryId} from './library-schema';
import { readQuery } from './read-query';
import { MAX_DEGREE_CONCEPTS } from '../shared/concept-state';
import { KNOWLEDGE_INGEST_KINDS, KNOWLEDGE_LAYERS, type ErrorBookStatus, type KnowledgeIngestInput, type KnowledgeLayer, type VerificationState } from '../shared/knowledge-os';
import { FsrsReviewInputSchema } from './fsrs';
import { ErrorBookCreateSchema, ErrorBookUpdateSchema } from './error-book';

const envelope=z.object({identity:z.object({provider:z.enum(['claude','codex','gemini']),parentSessionId:z.string().uuid(),toolUseId:z.string().min(1).max(200)}).strict(),input:z.record(z.string(),z.unknown())}).strict();

/** Uses the existing local input-tool and connected-agent credential middleware. */
export function knowledgeApi(app:Hono,service:BoardService){
  app.get('/api/knowledge/changes',c=>c.json(service.knowledge.activity(KnowledgeActivityQuerySchema.parse(readQuery(c.req.query())))));
  for(const domain of ['knowledge','library'] as const)app.post(`/input-api/${domain}/write`,async c=>{
    const {identity,input}=envelope.parse(await c.req.json()),credential=c.req.header('authorization')!.slice(7);
    const gate=await service.managedInput.gate(credential,identity,c.req.header('x-master-board-helper-pid'));
    if(input.action==='receipt'){
      const v=z.object({action:z.literal('receipt'),requestId:z.string().uuid(),token:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(input);
      return c.json(await (domain==='knowledge'?service.knowledgeDelivery:service.libraryDelivery).receipt(identity,v.requestId,v.token,gate.check));
    }
    const {action,...command}=input;z.literal('apply').parse(action);
    if(gate.caller){
      const actor=await service.knowledgeActor(gate.caller);
      gate.check();
      return c.json({status:'applied',result:domain==='knowledge'?service.writeKnowledge(actor,command):service.library.write(actor,command)});
    }
    return c.json(await (domain==='knowledge'?service.knowledgeDelivery:service.libraryDelivery).submit(identity,command,gate.check));
  });
  app.post('/input-api/knowledge/changes',async c=>{
    const {identity,input}=envelope.parse(await c.req.json()),credential=c.req.header('authorization')!.slice(7);
    if(service.managedInput.knows(credential))await service.managedInput.authorize(credential,identity,z.coerce.number().int().positive().parse(c.req.header('x-master-board-helper-pid')));
    // Shared read: no actor is claimed and no content value or question key is returned.
    return c.json(service.knowledge.changes(KnowledgeChangeQuerySchema.parse(input)));
  });
  app.post('/agent-api/knowledge/changes',async c=>c.json(service.knowledge.changes(KnowledgeChangeQuerySchema.parse(await c.req.json()))));
  app.post('/input-api/library/read',async c=>{
    const {identity,input}=envelope.parse(await c.req.json()),credential=c.req.header('authorization')!.slice(7);
    if(service.managedInput.knows(credential))await service.managedInput.authorize(credential,identity,z.coerce.number().int().positive().parse(c.req.header('x-master-board-helper-pid')));
    // #497: what the owner knows about concepts, as degrees. Read only; no page text.
    if(input.action==='state'){
      const ask=z.object({action:z.literal('state'),concepts:z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_DEGREE_CONCEPTS)}).strict().parse(input);
      return c.json({concepts:service.conceptStates.degrees(ask.concepts)});
    }
    const query=z.object({action:z.enum(['read','export']),target:z.enum(['tree','paths','path']),id:libraryId.optional()}).strict().parse(input);
    if(query.action==='export')return c.json(service.library.export(z.enum(['tree','path']).parse(query.target),query.id));
    return c.json(query.target==='tree'?service.library.tree():query.target==='paths'?{paths:service.library.paths()}:service.library.path(libraryId.parse(query.id)));
  });
  app.get('/api/library/tree',c=>c.json(service.library.tree()));
  app.get('/api/library/topics/:id',c=>{const topic=service.library.topic(c.req.param('id'));return topic?c.json({topic}):c.json({code:'LIBRARY_TOPIC_NOT_FOUND'},404);});
  app.get('/api/library/paths',c=>c.json({paths:service.library.paths()}));
  app.get('/api/library/paths/:id',c=>c.json(service.library.path(c.req.param('id'))));
  app.get('/api/library/resolve',c=>{
    const query=z.object({courseId:libraryId.optional(),artifactId:libraryId,questionId:libraryId.optional(),revision:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict().parse(readQuery(c.req.query()));
    return c.json(service.library.resolve(query));
  });
  app.get('/api/library/export',c=>{
    const query=z.object({target:z.enum(['tree','path']),id:libraryId.optional()}).strict().parse(readQuery(c.req.query()));
    return c.json(service.library.export(query.target,query.id));
  });
  const isObserver = (cookie: string | undefined, q: string | undefined) => /(?:^|;\s*)mb_observer=1(?:;|$)/.test(cookie ?? '') || q === '1';
  const layerSet = new Set<string>(KNOWLEDGE_LAYERS);
  const verStateSet = new Set<string>(['verified', 'draft', 'stale', 'contradicted']);
  app.get('/api/knowledge/stats', c => c.json(service.knowledgeIndex.ensureFresh(false)));
  app.post('/api/knowledge/reindex', c => {
    if (isObserver(c.req.header('cookie'), c.req.query('observer'))) return c.json({ code: 'OBSERVER_READ_ONLY' }, 403);
    return c.json(service.knowledgeIndex.sync(true));
  });
  app.get('/api/knowledge/recall', c => {
    const q = readQuery(c.req.query());
    const obs = isObserver(c.req.header('cookie'), q.observer);
    const layers = q.layers ? q.layers.split(',').map(s => s.trim()).filter((s): s is KnowledgeLayer => layerSet.has(s)) : undefined;
    const verificationStates = q.verificationStates
      ? q.verificationStates.split(',').map(s => s.trim()).filter((s): s is VerificationState => verStateSet.has(s))
      : undefined;
    const concepts = q.concepts ? q.concepts.split(',').map(s => s.trim()).filter(Boolean) : undefined;
    const limit = q.limit ? Math.min(40, Math.max(1, Number.parseInt(q.limit, 10) || 12)) : 12;
    const passagesPerHit = q.passagesPerHit ? Math.min(5, Math.max(0, Number.parseInt(q.passagesPerHit, 10) || 2)) : 2;
    const maxContextChars = q.maxContextChars ? Math.min(40_000, Math.max(200, Number.parseInt(q.maxContextChars, 10) || 6000)) : undefined;
    const maxContextTokens = q.maxContextTokens ? Math.min(10_000, Math.max(50, Number.parseInt(q.maxContextTokens, 10) || 1500)) : undefined;
    const packContext = q.packContext === '0' || q.packContext === 'false' ? false : true;
    const res = service.knowledgeRecall.recall({
      query: q.q ?? q.query ?? '',
      limit,
      layers,
      concepts,
      project: q.project ?? null,
      seenOnly: q.seenOnly === '1' || q.seenOnly === 'true',
      includePrivate: !obs,
      includeSuperseded: q.includeSuperseded === '1' || q.includeSuperseded === 'true',
      passagesPerHit,
      verificationStates,
      maxContextChars,
      maxContextTokens,
      packContext,
    });
    if (q.includeProfile === '1' || q.includeProfile === 'true') {
      const matchedIds = res.matchedConcepts.map(m => m.id);
      const learnerProfile = service.adaptiveQuestioning.profile({
        concepts: matchedIds.length ? matchedIds : concepts,
        query: q.q ?? q.query ?? '',
        includePrivate: !obs,
        limit: 8,
      });
      return c.json({ ...res, learnerProfile });
    }
    return c.json(res);
  });
  app.get('/api/knowledge/graph', c => {
    const q = readQuery(c.req.query());
    const obs = isObserver(c.req.header('cookie'), q.observer);
    const limit = q.limit ? Math.min(120, Math.max(5, Number.parseInt(q.limit, 10) || 40)) : 40;
    return c.json(service.knowledgeRecall.graph(q.center || null, limit, !obs));
  });
  app.get('/api/learning/fsrs', c => {
    const q = readQuery(c.req.query());
    const concepts = q.concepts ? q.concepts.split(',').map(s => s.trim()).filter(Boolean) : undefined;
    const cards = service.fsrs.list(concepts);
    return c.json({ cards, dueQueue: service.fsrs.dueQueue(20) });
  });
  app.post('/api/learning/fsrs/review', async c => {
    if (isObserver(c.req.header('cookie'), c.req.query('observer'))) return c.json({ code: 'OBSERVER_READ_ONLY' }, 403);
    const input = FsrsReviewInputSchema.parse(await c.req.json());
    return c.json({ card: service.fsrs.recordReview(input) });
  });
  app.get('/api/learning/error-book', c => {
    const q = readQuery(c.req.query());
    const obs = isObserver(c.req.header('cookie'), q.observer);
    const concepts = q.concepts ? q.concepts.split(',').map(s => s.trim()).filter(Boolean) : undefined;
    const status = (q.status === 'active' || q.status === 'improving' || q.status === 'resolved' || q.status === 'open')
      ? q.status as ErrorBookStatus | 'open' : undefined;
    const limit = q.limit ? Math.min(200, Math.max(1, Number.parseInt(q.limit, 10) || 50)) : 50;
    return c.json({ entries: service.errorBook.list({ conceptIds: concepts, status, includePrivate: !obs, limit }) });
  });
  app.post('/api/learning/error-book', async c => {
    if (isObserver(c.req.header('cookie'), c.req.query('observer'))) return c.json({ code: 'OBSERVER_READ_ONLY' }, 403);
    const input = ErrorBookCreateSchema.parse(await c.req.json());
    return c.json({ entry: service.errorBook.record(input) });
  });
  app.patch('/api/learning/error-book/:id', async c => {
    if (isObserver(c.req.header('cookie'), c.req.query('observer'))) return c.json({ code: 'OBSERVER_READ_ONLY' }, 403);
    const input = ErrorBookUpdateSchema.parse(await c.req.json());
    const entry = service.errorBook.update(c.req.param('id'), input);
    return entry ? c.json({ entry }) : c.json({ code: 'ERROR_BOOK_NOT_FOUND' }, 404);
  });
  app.get('/api/learning/adaptive-profile', c => {
    const q = readQuery(c.req.query());
    const obs = isObserver(c.req.header('cookie'), q.observer);
    const concepts = q.concepts ? q.concepts.split(',').map(s => s.trim()).filter(Boolean) : undefined;
    const limit = q.limit ? Math.min(30, Math.max(1, Number.parseInt(q.limit, 10) || 10)) : 10;
    return c.json(service.adaptiveQuestioning.profile({ concepts, query: q.q ?? q.query ?? '', limit, includePrivate: !obs }));
  });

  /* ───────────── Seamless Ingestion, Health Lint & Universal Cross-Agent MCP Endpoints ───────────── */

  const IngestInputSchema = z.object({
    kind: z.enum(KNOWLEDGE_INGEST_KINDS),
    title: z.string().max(240).optional(),
    url: z.string().max(2000).optional(),
    filePath: z.string().max(1000).optional(),
    content: z.string().max(400_000).optional(),
    summary: z.string().max(1000).optional(),
    concepts: z.array(z.string().min(1).max(160)).max(30).optional(),
    tags: z.array(z.string().min(1).max(80)).max(30).optional(),
    aliases: z.array(z.string().min(1).max(120)).max(30).optional(),
    verificationState: z.enum(['verified', 'draft', 'stale', 'contradicted']).optional(),
    sourceAgent: z.string().max(80).optional(),
    seenByOwner: z.boolean().optional(),
    persistTo: z.enum(['index-only', 'memory-note', 'wiki-proposal']).optional(),
    validFrom: z.string().max(40).optional(),
    supersedesId: z.string().max(240).optional(),
    explainsSourceId: z.string().max(240).optional(),
    claims: z
      .array(
        z.object({
          claimId: z.string().min(1).max(160).optional(),
          quote: z.string().min(1).max(10_000),
          speaker: z.string().max(240).optional(),
          kind: z.string().max(60).optional(),
          concepts: z.array(z.string().min(1).max(160)).max(20).optional(),
          keywords: z.array(z.string().min(1).max(80)).max(20).optional(),
          locator: z.string().max(240).optional(),
          statedAt: z.string().max(40).optional(),
        }),
      )
      .max(50)
      .optional(),
    strictClaims: z.boolean().optional(),
    syncFsrs: z.boolean().optional(),
    decisions: z.array(z.string().min(1).max(1000)).max(40).optional(),
    learnings: z.array(z.string().min(1).max(1000)).max(40).optional(),
    errorPatterns: z
      .array(
        z.object({
          conceptId: z.string().max(160).optional(),
          pattern: z.string().min(1).max(200),
          wrongMentalModel: z.string().min(1).max(1000).optional(),
          misconception: z.string().min(1).max(1000).optional(),
          correctMechanism: z.string().min(1).max(1000),
          triggerContext: z.string().max(1000).optional(),
          exampleRef: z.string().max(400).optional(),
        }),
      )
      .max(15)
      .optional(),
    fsrsReviews: z
      .array(
        z.object({
          conceptId: z.string().min(1).max(160),
          rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
          source: z.string().max(80).optional(),
          note: z.string().max(800).optional(),
        }),
      )
      .max(20)
      .optional(),
  });

  const authorizeMcp = async (c: Context) => {
    const { identity, input } = envelope.parse(await c.req.json());
    const credential = c.req.header('authorization')!.slice(7);
    if (service.managedInput.knows(credential)) {
      await service.managedInput.authorize(
        credential,
        identity,
        z.coerce.number().int().positive().parse(c.req.header('x-master-board-helper-pid')),
      );
    }
    return { identity, input };
  };

  app.post('/api/knowledge/ingest', async c => {
    if (isObserver(c.req.header('cookie'), c.req.query('observer'))) return c.json({ code: 'OBSERVER_READ_ONLY' }, 403);
    const body = IngestInputSchema.parse(await c.req.json()) as KnowledgeIngestInput;
    try {
      return c.json(await service.knowledgeIngest.ingest(body));
    } catch (error) {
      return c.json({ code: 'INGEST_FAILED', message: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  app.post('/api/knowledge/items/:id/seen', async c => {
    if (isObserver(c.req.header('cookie'), c.req.query('observer'))) return c.json({ code: 'OBSERVER_READ_ONLY' }, 403);
    const id = decodeURIComponent(c.req.param('id'));
    const body = z.object({ seen: z.boolean().default(true) }).parse(await c.req.json().catch(() => ({ seen: true })));
    const updated = service.knowledgeIndex.setItemSeen(id, body.seen);
    if (!updated) return c.json({ code: 'KNOWLEDGE_ITEM_NOT_FOUND' }, 404);
    return c.json({ id, seenByOwner: body.seen });
  });

  app.get('/api/knowledge/health', c => {
    const q = readQuery(c.req.query());
    const obs = isObserver(c.req.header('cookie'), q.observer);
    return c.json(service.knowledgeHealth.report({ includePrivate: !obs, reindex: q.reindex === '1' || q.reindex === 'true' }));
  });

  // Universal MCP: board_recall
  app.post('/input-api/knowledge/recall', async c => {
    const { input } = await authorizeMcp(c);
    const params = z
      .object({
        query: z.string().min(1).max(600),
        limit: z.number().int().min(1).max(30).optional(),
        kinds: z.array(z.enum(KNOWLEDGE_LAYERS)).optional(),
        verificationStates: z.array(z.enum(['verified', 'draft', 'stale', 'contradicted'])).optional(),
        seenOnly: z.boolean().optional(),
        includeSuperseded: z.boolean().optional(),
        includeProfile: z.boolean().optional(),
        maxContextChars: z.number().int().min(200).max(40_000).optional(),
        maxContextTokens: z.number().int().min(50).max(10_000).optional(),
        packContext: z.boolean().optional(),
      })
      .parse(input);
    const recall = service.knowledgeRecall.recall({
      query: params.query,
      limit: params.limit ?? 8,
      layers: params.kinds,
      verificationStates: params.verificationStates,
      seenOnly: params.seenOnly ?? false,
      includeSuperseded: params.includeSuperseded ?? false,
      includePrivate: true,
      maxContextChars: params.maxContextChars,
      maxContextTokens: params.maxContextTokens,
      packContext: params.packContext ?? true,
    });
    const wantProfile = params.includeProfile ?? true;
    if (wantProfile) {
      const matched = recall.matchedConcepts.length
        ? recall.matchedConcepts.map(c => c.id)
        : [...new Set(recall.hits.flatMap(h => h.concepts))].slice(0, 6);
      const profile = service.adaptiveQuestioning.profile({
        concepts: matched.length ? matched : undefined,
        query: params.query,
        limit: 5,
        includePrivate: true,
      });
      return c.json({ ...recall, adaptiveBriefs: profile.briefs, dueQueue: profile.dueQueue.slice(0, 5) });
    }
    return c.json(recall);
  });

  // Universal MCP: board_ingest
  app.post('/input-api/knowledge/ingest', async c => {
    const { identity, input } = await authorizeMcp(c);
    const body = IngestInputSchema.parse(input) as KnowledgeIngestInput;
    try {
      const result = await service.knowledgeIngest.ingest({
        ...body,
        sourceAgent: body.sourceAgent ?? identity.provider,
      });
      return c.json(result);
    } catch (error) {
      return c.json({ code: 'INGEST_FAILED', message: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  // Universal MCP: board_learner_profile (read adaptive briefs OR record FSRS review / Error Book pattern)
  app.post('/input-api/knowledge/learner-profile', async c => {
    const { identity, input } = await authorizeMcp(c);
    const action = typeof input.action === 'string' ? input.action : 'profile';
    if (action === 'review') {
      const rev = FsrsReviewInputSchema.parse({
        conceptId: input.conceptId,
        rating: input.rating,
        source: ['mock', 'night', 'practice', 'tutor', 'session', 'manual'].includes(String(input.source ?? '')) ? input.source : 'session',
        note: input.note,
      });
      return c.json({ card: service.fsrs.recordReview(rev) });
    }
    if (action === 'record-error') {
      const err = ErrorBookCreateSchema.parse({
        conceptId: input.conceptId ?? 'general',
        pattern: input.pattern,
        wrongMentalModel: input.wrongMentalModel ?? input.misconception,
        correctMechanism: input.correctMechanism,
        triggerContext: input.triggerContext ?? input.context,
        exampleRef: input.exampleRef,
      });
      return c.json({ entry: service.errorBook.record(err) });
    }
    if (action === 'update-error') {
      const id = z.string().min(1).max(200).parse(input.id);
      const patch = ErrorBookUpdateSchema.parse({ status: input.status, correctMechanism: input.correctMechanism, wrongMentalModel: input.wrongMentalModel });
      const entry = service.errorBook.update(id, patch);
      return entry ? c.json({ entry }) : c.json({ code: 'ERROR_BOOK_NOT_FOUND' }, 404);
    }
    const q = z
      .object({
        action: z.literal('profile').optional(),
        concepts: z.array(z.string().min(1).max(160)).max(25).optional(),
        query: z.string().max(400).optional(),
        limit: z.number().int().min(1).max(30).optional(),
      })
      .parse(input);
    return c.json(
      service.adaptiveQuestioning.profile({
        concepts: q.concepts,
        query: q.query ?? '',
        limit: q.limit ?? 8,
        includePrivate: true,
      }),
    );
  });

  // Universal MCP: board_knowledge_health
  app.post('/input-api/knowledge/health', async c => {
    const { input } = await authorizeMcp(c);
    const q = z.object({ reindex: z.boolean().optional() }).parse(input);
    return c.json(service.knowledgeHealth.report({ includePrivate: true, reindex: q.reindex ?? false }));
  });
}
