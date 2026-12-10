// Resolves tsx from this installed app, independently of the caller's cwd.
import { register } from 'tsx/esm/api';
register();
await import('./reader-batch.ts');
