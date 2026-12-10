import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { CALLER, MANIFEST, NATIVE, QUESTION_REQUEST, REQUEST, THREAD, openAnswers, openArtifacts, openBoard, openService } from './send-crash-world';

/* The process that dies: it reaches one exact point of a send on a disk database, and ends with SIGKILL, as a crash does. */
const [scenario, home] = process.argv.slice(2);
const die = (): never => { process.kill(process.pid, 'SIGKILL'); throw Error('Still alive'); };
setTimeout(() => process.exit(3), 15_000);
const message = { requestId: REQUEST, text: 'Accepted before the crash' };
const heldAgain = { owner: 'desktop' as const, reason: 'NATIVE_OWNED_ELSEWHERE', pids: [] };

function onSave(chat: unknown, when: (value: { queue?: unknown[]; queueHold?: string | null }) => boolean) {
  const target = chat as { saveBinding: (id: string, value: { queue?: unknown[]; queueHold?: string | null }) => void };
  const save = target.saveBinding.bind(target);
  target.saveBinding = (id, value) => { if (when(value)) die(); save(id, value); };
}

const asked = (attention: ReturnType<typeof openAnswers>['attention']) => {
  const question = attention.ask(CALLER, { requestId: randomUUID(), question: 'Which ledger do we keep?' });
  attention.answer(question.id, { requestId: QUESTION_REQUEST, revision: question.revision, contentHash: question.contentHash, route: 'tool-response', text: 'The first one' });
  return question;
};

switch (scenario) {
  case 'requeue': {
    // A holder came back before the engine started. The turn goes away, and the stop falls between that and the requeue.
    const { chat } = openBoard(home, { owner: read => (read >= 3 ? heldAgain : null) });
    onSave(chat, value => value.queueHold === 'NATIVE_OWNED_ELSEWHERE');
    await chat.accept(THREAD, message);
    break;
  }
  case 'before-engine': {
    // The turn is recorded and its engine has not started.
    const { chat } = openBoard(home, { owner: read => (read >= 3 ? die() : null) });
    await chat.accept(THREAD, message);
    break;
  }
  case 'queue-to-turn': {
    // The message leaves the queue, and the stop falls before its turn is written.
    const { chat } = openBoard(home);
    onSave(chat, value => value.queue?.length === 0);
    await chat.accept(THREAD, message);
    break;
  }
  case 'engine-started': {
    const { chat } = openBoard(home, { driver: async () => die() });
    await chat.accept(THREAD, message);
    break;
  }
  case 'answer-before-queue': {
    const { store } = openBoard(home);
    const { attention, answers } = openAnswers(store, async () => die());
    await answers.deliver(asked(attention).id);
    break;
  }
  case 'answer-after-queue': {
    const { store, chat } = openBoard(home);
    const { attention, answers } = openAnswers(store, async (target, text, requestId, humanAt) => {
      await chat.acceptAnswer(target, { requestId, text }, Date.parse(humanAt));
      return die();
    });
    await answers.deliver(asked(attention).id);
    break;
  }
  case 'page-answer-before-queue':
  case 'page-answer-before-claim': {
    const { store } = openBoard(home);
    const { artifacts, service } = openArtifacts(store, home, { send: async () => die() });
    const { artifact } = artifacts.register(MANIFEST, home);
    if (scenario === 'page-answer-before-claim') artifacts.claimDelivery = () => die();
    const draft = artifacts.saveDraft(MANIFEST.id, { questionId: 'restart', revision: artifact.revision, expectedVersion: 0, text: 'The file survives', requestId: randomUUID() });
    await service.submit(artifact.id, { questionId: 'restart', revision: artifact.revision, draftVersion: draft.version, text: 'The file survives', assistance: 'none', requestId: randomUUID() });
    break;
  }
  case 'bridge-before-receipt': {
    // The bridge took the answer, and the Board dies before the receipt is written.
    const service = openService(home, new BoardStore(join(home, 'board.sqlite')));
    service.sessions = async () => [{ id: 'bridge-1', source: 'happier', provider: 'claude', nativeId: NATIVE, capabilities: { send: true } }];
    service.bridge = { identity: async () => NATIVE, send: async () => die() };
    const question = service.attention.ask(CALLER, { requestId: randomUUID(), question: 'Which ledger do we keep?' });
    service.attention.answer(question.id, { requestId: QUESTION_REQUEST, revision: question.revision, contentHash: question.contentHash, route: 'tool-response', text: 'The first one' });
    break;
  }
  default:
    process.exit(2);
}
// Reached only when the crash point was not: the test sees a clean exit and fails.
await new Promise(done => setTimeout(done, 5000));
process.exit(4);
