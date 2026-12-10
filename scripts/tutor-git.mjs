// Resolve the installed loader independently of the role's working directory.
import { register } from 'tsx/esm/api';
register();
await import('./tutor-git.ts');
