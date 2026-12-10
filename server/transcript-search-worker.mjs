// #583: entry of the transcript search worker. The server runs TypeScript through tsx, and a worker thread does not
// get tsx's hooks from the parent: register them here, then load the worker's code.
import { register } from 'tsx/esm/api';
register();
await import('./transcript-search-worker.ts');
