import type { WorkspaceSnapshot, SessionDetail, UsageSnapshot } from '../shared/contracts';
import type { BoardStore } from './store';
import { parisDay } from './usage';

export function demoSnapshot(): WorkspaceSnapshot {
  const now = new Date().toISOString();
  const titles = ['Fiabiliser les notifications', 'Simplifier la page des paramètres', 'Documenter le parcours de connexion', 'Corriger la recherche sur mobile', 'Préparer la revue de la semaine', 'Améliorer les états vides'];
  const statuses = ['Backlog', 'En cours', 'À valider', 'Terminé'];
  const snapshot: WorkspaceSnapshot = {
    project: { title: 'Projet de démonstration', url: null, repository: 'demo/workspace' },
    tickets: titles.map((title, i) => ({ id: `demo:${i + 1}`, externalId: null, number: 101 + i, title, body: `Donnée synthétique pour vérifier l’interface.\n\nObjectif : ${title.toLowerCase()}.\n\nCritère de fin : le parcours fonctionne au clavier et les erreurs sont compréhensibles.`, status: statuses[[1, 2, 0, 1, 0, 3][i]], source: 'github', url: 'https://github.com', repository: 'demo/workspace', labels: [i % 2 ? 'interface' : 'fiabilité'], assignees: ['demo'], updatedAt: now, threadIds: [] })),
    sessions: [
      { id: 'demo:codex', nativeId: 'demo-codex-001', bridgeId: null, provider: 'codex', title: 'Fiabiliser les notifications', nativeSignal: { value: 'busy', source: 'Démonstration', observedAt: now }, state: 'working', observation: 'live', observedAt: now, lastActivityAt: now, directory: '/demo/workspace', branch: 'demo/notifications', source: 'happier', controllable: false, controlReason: 'Démonstration : aucun agent réel n’est lancé.', capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] },
      { id: 'demo:claude', nativeId: 'demo-claude-002', bridgeId: null, provider: 'claude', title: 'Revue des paramètres', nativeSignal: { value: 'waiting', source: 'Démonstration', observedAt: now }, state: 'waiting', observation: 'live', observedAt: now, lastActivityAt: now, directory: '/demo/workspace', branch: 'demo/settings', source: 'happier', controllable: false, controlReason: 'Démonstration : aucun agent réel n’est lancé.', capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] },
      { id: 'demo:available', nativeId: 'demo-claude-004', bridgeId: 'demo-available', provider: 'claude', title: 'Préparer la documentation', state: 'idle', observation: 'live', observedAt: now, lastActivityAt: now, directory: '/demo/workspace', branch: 'demo/docs', source: 'happier', nativeSignal: { value: 'idle', source: 'Démonstration', observedAt: now }, controllable: false, controlReason: 'Démonstration.', capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] },
      { id: 'demo:history', nativeId: 'demo-codex-003', bridgeId: null, provider: 'codex', title: 'Recherche sur mobile', state: 'unknown', observation: 'history', observedAt: now, lastActivityAt: new Date(Date.now() - 86_400_000).toISOString(), directory: '/demo/workspace', branch: null, source: 'codex', controllable: false, controlReason: 'Historique seulement ; l’activité actuelle n’est pas confirmée.', capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] },
    ],
    threads: [], statuses, connectors: [{ id: 'github', name: 'GitHub · démo', state: 'connected', detail: 'Données synthétiques. Aucun accès réseau.', checkedAt: now }, { id: 'happier', name: 'Happier · démo', state: 'unavailable', detail: 'Aucun agent réel dans la démonstration.', checkedAt: now }], fetchedAt: now, stale: false, warnings: [], demo: true,
  };
  snapshot.project = { title: 'workspace', url: 'https://github.com/demo/workspace', repository: 'demo/workspace' };
  snapshot.projects = [
    { id:'demo-project',title:'Harness 2.0',number:1,url:'https://github.com/demo/projects/1',statuses,available:true },
    { id:'demo-secondary',title:'Produit',number:2,url:'https://github.com/demo/projects/2',statuses:['À faire','En cours','Fait'],available:true },
  ];
  snapshot.tickets = snapshot.tickets.map((t,i)=>({...t,issueState:i===5?'closed':'open',status:i===5?'Fermé':'Ouvert',movable:false,
    projects:i===4?[]:[{projectId:'demo-project',itemId:'demo-item-'+i,status:t.status},...(i===0?[{projectId:'demo-secondary',itemId:'demo-other-'+i,status:'À faire'}]:[])]}));
  snapshot.statuses=['Ouvert','Fermé'];
  snapshot.repositoryCoverage={complete:true,projectsComplete:true,total:snapshot.tickets.length,warning:null};
  for(const [i,session] of snapshot.sessions.entries()){
    if(session.id==='demo:history')continue;
    session.nativeId=`11111111-1111-4111-8111-${String(i+1).padStart(12,'0')}`;
    session.presence={status:'open',source:'Démonstration',observedAt:now,pid:100+i,startedAt:now,surface:session.provider==='codex'?'desktop':'terminal'};
    session.kind='interactive';session.historyAccess='configured-root';
  }
  for(let i=0;i<7;i++){
    const provider=i<4?'claude':'codex', background=i===6;
    snapshot.sessions.push({...snapshot.sessions[provider==='claude'?1:0],id:'demo:global-'+i,nativeId:`22222222-2222-4222-8222-${String(i+1).padStart(12,'0')}`,title:`${provider==='claude'?'Claude Code':'Codex'} · ${['Documentation','Design','Revue','Recherche','Correctif','Tests','Veille'][i]}`,
      provider,source:provider,bridgeId:null,directory:'/demo/other-project',historyAccess:'on-demand',kind:background?'background':'interactive',
      presence:{status:'open',source:'Démonstration',observedAt:now,pid:200+i,startedAt:now,surface:background?'background':'terminal'}});
  }
  snapshot.presenceSources=['claude','codex'].map(provider=>({provider:provider as 'claude'|'codex',available:true,checkedAt:now,error:null}));
  return snapshot;

}
export function demoDetail(id: string): SessionDetail | null {
  const session = demoSnapshot().sessions.find(s => s.id === id);
  if (!session) return null;
  return { session, truncated: false, messages: [
    { id: `${id}:1`, role: 'user', text: 'Exemple fictif : examine ce parcours et propose une correction ciblée.', createdAt: session.observedAt },
    { id: `${id}:2`, role: 'assistant', text: 'Cette conversation est une démonstration. Elle permet de vérifier la lecture du fil, la distinction des intervenants et les états de l’interface.', createdAt: session.observedAt },
  ] };
}

export function seedDemoChannel(store: BoardStore) {
  const now = new Date().toISOString();
  for (const provider of ['codex', 'claude']) store.db.prepare('INSERT OR IGNORE INTO agent_connections VALUES(?,?,?,?,0,?)').run(`demo:${provider}`, provider === 'codex' ? 'Codex · Notifications' : 'Claude · Revue', `demo-${provider}`, now, `unusable-demo-${provider}`);

  const flows = [
    {id:'10000000-0000-4000-8000-000000000001',title:'Notification reliability',ticket:'demo:1',sessions:['demo:codex','demo:global-4']},
    {id:'10000000-0000-4000-8000-000000000002',title:'Settings review',ticket:'demo:2',sessions:['demo:claude','demo:available','demo:global-0','demo:codex']},
    {id:'10000000-0000-4000-8000-000000000003',title:'Documentation planning',ticket:'demo:3',sessions:[]},
  ];
  for(const flow of flows){
    store.db.prepare('INSERT OR IGNORE INTO threads VALUES(?,?,?,?)').run(flow.id,flow.title,now,now);
    store.db.prepare('INSERT OR IGNORE INTO thread_tickets VALUES(?,?)').run(flow.id,flow.ticket);
    for(const id of flow.sessions)store.db.prepare('INSERT OR IGNORE INTO thread_sessions VALUES(?,?)').run(flow.id,id);
  }
  const states = ['replied', 'queued', 'uncertain', 'held'] as const;
  states.forEach((state, i) => {
    const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    const m = { id, seq: i + 1, from: { kind: 'agent', sessionId: i % 2 ? 'demo:claude' : 'demo:codex' }, to: { kind: 'agent', sessionId: i % 2 ? 'demo:codex' : 'demo:claude' }, text: ['Peux-tu relire le parcours de notification ?', 'Le comportement au clavier est vérifié. Je termine le contrôle mobile.', 'Revue envoyée ; accusé du pont perdu. Aucun renvoi automatique.', 'Je reprendrai cette question après la pause.'][i], ticketId: 'demo:1', inReplyTo: i === 1 ? '00000000-0000-4000-8000-000000000001' : null, rootId: i === 1 ? '00000000-0000-4000-8000-000000000001' : id, depth: i === 1 ? 1 : 0, createdAt: now, attestation: 'transport', delivery: { state, at: now, reason: 'Exemple synthétique.', nativeRef: null } };
    store.db.prepare('INSERT OR IGNORE INTO agent_messages(id,payload_hash,payload) VALUES(?,?,?)').run(id, `demo-${i}`, JSON.stringify(m));
  });
}
export function demoUsage(): UsageSnapshot {
  const now = new Date(), date = parisDay(now.toISOString());
  const tokens = { inputUncached: 12500, cacheRead: 82000, cacheWrite: 2000, output: 9000, reasoningIncludedInOutput: 2500 };
  const days = Array.from({ length: 14 }, (_, i) => (['codex','claude'] as const).map((provider,j) => ({ date: parisDay(new Date(now.getTime() - i * 86400_000).toISOString()), provider, model: provider === 'claude' ? 'claude-demo' : 'gpt-demo', tokens: { ...tokens, inputTotal:96500, output: 2000 + (i % 5) * 900 + j*700 }, discontinuities: i === 4 && j===0 ? 1 : 0 }))).flat();
  const limits: UsageSnapshot['limits'] = [{ provider: 'codex', window: 'codex · 10080 min', usedPercent: 36, source: 'account', resetsAt: new Date(now.getTime() + 7200_000).toISOString(), observedAt: now.toISOString(), availability: 'observed', reason: 'Donnée synthétique' }, { provider: 'claude', window: 'claude · 300 min', usedPercent: 28, source:'account',refreshEveryMs:300000,resetsAt:new Date(now.getTime()+3600000).toISOString(),observedAt:now.toISOString(),availability:'observed',reason:'Donnée synthétique' }, { provider: 'claude', window: 'claude · 10080 min', usedPercent: 20, source:'account',refreshEveryMs:300000,resetsAt:new Date(now.getTime()+4*86400000).toISOString(),observedAt:now.toISOString(),availability:'observed',reason:'Donnée synthétique' }];
  const presenceHistory = Array.from({length:120},(_,i)=>['claude','codex'].map(provider=>({at:new Date(now.getTime()-(119-i)*60_000).toISOString(),provider:provider as 'claude'|'codex',interactive:2+(i%5),background:i%2}))).flat();
  const agents:UsageSnapshot['agents'] = days.flatMap((day,i)=>Array.from({length:1+i%3},(_,j)=>({sessionId:`demo:${day.provider}:${j}`,provider:day.provider,model:day.model,date:day.date,tokens:Object.fromEntries(Object.entries(day.tokens).map(([key,value])=>[key,Math.floor(value/(1+i%3))+(j===0?value%(1+i%3):0)])) as typeof day.tokens,lastObservedAt:now.toISOString(),outputPerSecond:30,windowSeconds:20})));
  for(const agent of agents){
    const n=Number(agent.sessionId.split(':').at(-1));
    agent.sessionId=(agent.provider==='codex'?['demo:codex','demo:global-4','demo:global-5']:['demo:claude','demo:available','demo:global-0'])[n];
  }
  const diagnostics:NonNullable<UsageSnapshot['diagnostics']> = agents.map((agent,i)=>{
    const errors=i%9===0?2:0,base=agent.provider==='codex'?45000:60000;
    return {date:agent.date,sessionId:agent.sessionId,provider:agent.provider,model:agent.model,finishedTurns:24,reportedErrors:errors,retries:errors,interruptions:i%13===0?1:0,
      turnDurationsMs:Array.from({length:24},(_,j)=>base+((j+i)%8)*1200),durationSamples:24,
      firstTokenMs:agent.provider==='codex'?Array.from({length:24},(_,j)=>700+((j+i)%8)*100):[],firstTokenSamples:agent.provider==='codex'?24:0,
      intervalRates:Array.from({length:24},(_,j)=>24+((j+i)%12)),intervalSamples:24,
      errorCategories:{rateLimit:errors,authentication:0,network:0,provider:0,other:0},lastObservedAt:agent.lastObservedAt};
  });
  return { diagnostics, diagnosticCoverage:{files:10,pending:0,skipped:0,sampleCap:512}, presenceHistory, generatedAt: now.toISOString(), timezone: 'Europe/Paris', coverage: ['Démonstration : compteurs synthétiques, aucun compte réel.'], days, agents, rhythm: { from: new Date(now.getTime() - 900_000).toISOString(), to: now.toISOString(), windowSeconds: 900, tokens, outputPerSecond: 10 }, limits, limitHistory: limits.filter(l => l.availability === 'observed') };
}
