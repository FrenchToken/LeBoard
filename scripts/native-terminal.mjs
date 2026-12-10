// Only starts a native UI. No prompt, message injection, or model loop.
import { spawn, spawnSync } from 'node:child_process';
const [provider, action, id] = process.argv.slice(2);
const validId=action==='attach'&&provider==='claude'?/^[0-9a-f]{8}$/i.test(id):/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
if (!['codex','claude'].includes(provider) || !['resume','fork','attach'].includes(action) || !validId) process.exit(2);
if (process.env.TMUX_PANE) spawnSync('tmux', ['-L','master-board','set-option','-p','-t',process.env.TMUX_PANE,'remain-on-exit','on']);
const settings=JSON.parse(process.argv[5]??'{}');
const model=typeof settings.model==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,99}$/.test(settings.model)?['--model',settings.model]:[];
const effort=['none','minimal','low','medium','high','xhigh','max','ultra','ultracode'].includes(settings.effort)?settings.effort:null;
const sandbox=settings.sandbox==='workspace-write'?'workspace-write':'read-only';
const permission=['default','plan','dontAsk','acceptEdits','auto'].includes(settings.claudePermission)?settings.claudePermission:'default';
const args = provider === 'codex'
  ? [action === 'fork' ? 'fork' : 'resume', id, '--no-daemon','-c','check_for_update_on_startup=false','--sandbox',sandbox,'--ask-for-approval','on-request',...model,...(effort?['-c',`model_reasoning_effort="${effort}"`]:[])]
  : action === 'attach' ? ['attach',id] : ['--resume',id,...(action === 'fork' ? ['--fork-session'] : []),'--permission-mode',permission,...model,...(effort?['--effort',effort]:[])];
const child = spawn(provider,args,{stdio:'inherit',env:process.env});
child.on('error', () => { process.stderr.write('The native application could not start.\n');process.exitCode=1; });
child.on('exit', code => { process.exitCode=code??1; });
for (const signal of ['SIGTERM','SIGHUP']) process.on(signal,()=>{child.kill(signal);});
