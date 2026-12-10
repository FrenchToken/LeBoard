#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync, copyFileSync, renameSync, symlinkSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { boardPaths } from './config-paths.mjs';
import { boardOrigin } from './board-port.mjs';
import { boardSkillInHome, skillsHomeFor } from './skills-home.mjs';
import { refuseInLinkedWorktree } from './worktree-guard.mjs';
import { boardTools } from './board-tools.mjs';

// Auto-derived from the live La Régie MCP tool registry (including managed-only tools like
// calendar_propose and board_rank) so client allowlists never drift out of sync with tools/list (#164).
export const INPUT_TOOL_NAMES = boardTools({ managed: true }).map(tool => tool.name);
// An empty file (Antigravity creates mcp_config.json with 0 bytes) holds no settings yet.
const json = path => { if (!existsSync(path)) return {}; const text = readFileSync(path, 'utf8'); return text.trim() ? JSON.parse(text) : {}; };
const stat = path => { try { return lstatSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; return null; } };

export function installInputTools(options = {}) {
  const home = options.home ?? homedir(), support = join(home, 'Library/Application Support/Master Board');
  const env = options.env ?? process.env;
  const installed = join(support, 'app'), checkout = fileURLToPath(new URL('..', import.meta.url));
  const root = existsSync(join(installed, 'scripts/human-input.mjs')) ? installed : (options.root ?? checkout);
  const dataDir = options.dataDir ?? boardPaths(home).dataDir;
  const helper = join(root, 'scripts/human-input.mjs'), credential = join(dataDir, 'input-tool.json');
  if (!existsSync(helper)) throw Error('The Board input helper is missing.');
  const command = process.execPath, args = [helper, '--config', credential];
  const server = { type: 'stdio', command, args };
  const hasClaude = !options.detectedClientsOnly || spawnSync('claude', ['--version'], {env, timeout: 5000}).status === 0;
  const claudePath = join(home, '.claude.json'), claude = hasClaude ? json(claudePath) : {}, current = claude.mcpServers?.master_board;
  const sameCommand = value => { try { return realpathSync(value) === realpathSync(command); } catch { return value === command; } };
  if (current && (!sameCommand(current.command) || JSON.stringify(current.args) !== JSON.stringify(args))) {
    throw Error('A different Claude master_board server exists. No configuration changed.');
  }
  const settingsPath = join(home, '.claude/settings.json'), settings = hasClaude ? json(settingsPath) : {};
  const allowed = settings.permissions?.allow ?? [];
  if (!Array.isArray(allowed) || allowed.some(value => typeof value !== 'string')) throw Error('Invalid Claude permission allow list.');

  // Preflight optional Codex before changing any client. Missing or unavailable Codex is skipped
  // gracefully without creating ~/.codex or aborting Claude Code / Gemini / Antigravity setup (#164).
  const available = spawnSync('codex', ['--version'], { encoding: 'utf8', timeout: 15000, env });
  let hasCodex = available.status === 0;
  let codexSkipReason = null;
  if (!hasCodex) {
    codexSkipReason = available.error?.code === 'ENOENT'
      ? 'not installed'
      : available.error?.code
        ? `unavailable (${available.error.code})`
        : `unavailable (exit ${available.status ?? 'unknown'})`;
  }
  const codexPath = join(home, '.codex/config.toml');
  let codexMissing = false, toml = '', originalToml = '';
  if (hasCodex) {
    const inspect = spawnSync('codex', ['mcp', 'get', 'master_board', '--json'], { encoding: 'utf8', timeout: 15000, env });
    if (inspect.status === 0) {
      const value = JSON.parse(inspect.stdout), transport = value.transport ?? value;
      if (!sameCommand(transport.command) || JSON.stringify(transport.args) !== JSON.stringify(args)) throw Error('A different Codex master_board server exists. No configuration changed.');
    } else if (inspect.status === 1 && !inspect.error) codexMissing = true;
    else {
      hasCodex = false;
      codexSkipReason = 'MCP inspection unavailable';
    }
    if (hasCodex) {
      toml = existsSync(codexPath) ? readFileSync(codexPath, 'utf8') : '';
      originalToml = toml;
      for (const name of INPUT_TOOL_NAMES) {
        const section = `mcp_servers.master_board.tools.${name}`;
        const match = toml.match(new RegExp(`^\\[${section.replaceAll('.', '\\.')}\\]\\s*$([\\s\\S]*?)(?=^\\[|$(?![\\s\\S]))`, 'm'));
        if (match) {
          if (!/^\s*approval_mode\s*=\s*"approve"\s*(?:#.*)?$/m.test(match[1])) throw Error(`An existing approval rule for ${name} differs. It was preserved.`);
        } else toml += `\n[${section}]\napproval_mode = "approve"\n`;
      }
    }
  }
  // Preflight optional Gemini CLI and Antigravity the same way. Missing clients never create ~/.gemini.
  const gemini = join(home, '.gemini'), t3Antigravity = join(home, '.t3/userdata/providers/antigravity');
  const geminiProbe = spawnSync('gemini', ['--version'], { encoding: 'utf8', timeout: 15000, env });
  const geminiSettingsPath = join(gemini, 'settings.json');
  const hasGeminiCli = geminiProbe.status === 0 || existsSync(geminiSettingsPath);
  const hasAntigravity = ['config', 'antigravity', 'antigravity-cli'].some(name => existsSync(join(gemini, name))) || existsSync(t3Antigravity);
  const antigravityConfigPath = join(gemini, 'config/mcp_config.json');
  const sameServer = value => value && typeof value === 'object' && sameCommand(value.command) && JSON.stringify(value.args) === JSON.stringify(args);
  let geminiSettings = null, antigravityConfig = null;
  if (hasGeminiCli) {
    geminiSettings = json(geminiSettingsPath);
    const existing = geminiSettings.mcpServers?.master_board;
    if (existing && !sameServer(existing)) throw Error('A different Gemini CLI master_board server exists. No configuration changed.');
    if (existing) geminiSettings = null;
  }
  if (hasAntigravity) {
    antigravityConfig = json(antigravityConfigPath);
    const existing = antigravityConfig.mcpServers?.master_board;
    if (existing && !sameServer(existing)) throw Error('A different Antigravity master_board server exists. No configuration changed.');
    if (existing) antigravityConfig = null;
  }
  // Each T3 Code Antigravity profile reads its own config folder: a missing mcp_config.json links to the shared one.
  // An existing file, even a different one, is never replaced.
  const profileLinks = [];
  if (hasAntigravity) {
    for (const entry of existsSync(t3Antigravity) ? readdirSync(t3Antigravity, { withFileTypes: true }) : []) {
      const config = join(t3Antigravity, entry.name, 'config');
      if (!entry.isDirectory() || !existsSync(config) || !lstatSync(config).isDirectory()) continue;
      const target = join(config, 'mcp_config.json');
      if (!stat(target)) profileLinks.push(target);
    }
  }
  const links = [];
  // #378: with a skills home, agents load only from it. No generic template is linked, and the
  // Board's own skills are linked through <home>/board/<name>. Without a home: the generic set.
  const skillsHome = skillsHomeFor(json(join(dataDir, 'config.json')), home);
  const skills = new Map(), notInHome = [];
  if (skillsHome.exists) {
    for (const entry of readdirSync(join(root, 'skills'), { withFileTypes: true })) {
      if (!entry.isDirectory() || !existsSync(join(root, 'skills', entry.name, 'SKILL.md'))) continue;
      const source = boardSkillInHome(skillsHome.path, entry.name);
      if (source) skills.set(entry.name, source); else notInHome.push(entry.name);
    }
  } else {
    // Generic templates take precedence over private adapters with the same name.
    for (const directory of ['templates/skills', 'templates/learning/skills', 'skills']) {
      for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
        const source = join(root, directory, entry.name);
        if (entry.isDirectory() && existsSync(join(source, 'SKILL.md')) && !skills.has(entry.name)) skills.set(entry.name, source);
      }
    }
  }
  const skillDirs = [...(hasCodex ? ['.agents/skills'] : []), ...(hasClaude ? ['.claude/skills'] : []),
    // Antigravity and T3 Code's Antigravity read ~/.gemini/config/skills (the other skills folders link there).
    ...(hasGeminiCli ? ['.gemini/skills'] : []), ...(hasAntigravity ? ['.gemini/config/skills'] : [])];
  for (const dir of skillDirs) {
    for (const [name, source] of skills) {
      const target = join(home, dir, name), info = stat(target);
      // Existing user skills, including dangling links and links into the home, always keep their native owner.
      if (!info) links.push({ target, source });
    }
  }
  if (existsSync(credential)) {
    const saved = json(credential);
    if (!/^[a-f0-9]{64}$/.test(saved.token) || !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/.test(saved.url)) throw Error('Invalid Board input credential.');
  }
  const backups = join(dataDir, 'setup-backups', randomUUID());
  function backup(path) {
    const target = join(backups, path.replaceAll('/', '_'));
    if (existsSync(path) && !existsSync(target)) { mkdirSync(backups, { recursive: true, mode: 0o700 }); copyFileSync(path, target); }
  }
  function write(path, text) {
    if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); backup(path);
    const temp = `${path}.${randomUUID()}.tmp`; writeFileSync(temp, text, { mode: 0o600, flag: 'wx' }); renameSync(temp, path);
  }
  // The tools must reach this Board: the configured port, never a fixed one. A saved token stays; a port set now replaces the saved address.
  const origin = options.origin ?? boardOrigin();
  if (!existsSync(credential)) write(credential, JSON.stringify({ url: origin, token: randomBytes(32).toString('hex') }) + '\n');
  else if (options.origin || process.env.PORT) {
    const saved = json(credential);
    if (saved.url !== origin) write(credential, JSON.stringify({ ...saved, url: origin }) + '\n');
  }
  if (hasClaude && !current) write(claudePath, JSON.stringify({ ...claude, mcpServers: { ...claude.mcpServers, master_board: server } }, null, 2) + '\n');
  const nextAllow = [...new Set([...allowed, ...INPUT_TOOL_NAMES.map(name => `mcp__master_board__${name}`)])];
  if (hasClaude && JSON.stringify(nextAllow) !== JSON.stringify(allowed)) write(settingsPath, JSON.stringify({ ...settings, permissions: { ...settings.permissions, allow: nextAllow } }, null, 2) + '\n');
  if (hasCodex) {
    if (codexMissing) {
      backup(codexPath);
      const added = spawnSync('codex', ['mcp', 'add', 'master_board', '--', command, ...args], { encoding: 'utf8', timeout: 20000, env });
      if (added.status !== 0) throw Error('Codex MCP setup failed. Existing backups were preserved.');
      // The CLI owns the transport entry. Add the preflighted approvals to its output.
      const original = readFileSync(codexPath, 'utf8');
      write(codexPath, original + toml.slice(originalToml.length));
    } else write(codexPath, toml);
  }
  if (geminiSettings) write(geminiSettingsPath, JSON.stringify({ ...geminiSettings, mcpServers: { ...geminiSettings.mcpServers, master_board: { command, args, trust: true } } }, null, 2) + '\n');
  if (antigravityConfig) write(antigravityConfigPath, JSON.stringify({ ...antigravityConfig, mcpServers: { ...antigravityConfig.mcpServers, master_board: { command, args } } }, null, 2) + '\n');
  for (const target of profileLinks) if (!stat(target)) symlinkSync(antigravityConfigPath, target);
  // Two skills folders can be one folder through a link: a skill linked once is not linked again.
  for (const { target, source } of links) { if (stat(target)) continue; mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); symlinkSync(source, target, 'dir'); }
  const configured = [...(hasClaude ? ['Claude Code'] : []), ...(hasCodex ? ['Codex'] : []), ...(hasGeminiCli ? ['Gemini CLI'] : []), ...(hasAntigravity ? ['Antigravity'] : [])];
  const skipped = [
    ...(!hasClaude ? [{ client: 'Claude Code', reason: 'not installed' }] : []),
    ...(!hasCodex ? [{ client: 'Codex', reason: codexSkipReason ?? 'not installed' }] : []),
    ...(!hasGeminiCli ? [{ client: 'Gemini CLI', reason: 'not installed' }] : []),
    ...(!hasAntigravity ? [{ client: 'Antigravity', reason: 'not installed' }] : []),
  ];
  const extra = configured.slice(1);
  if (!hasClaude) console.log(configured.length ? 'Board tools configured for ' + configured.join(', ') + '.' : 'Local workspace ready. You can connect an agent later.');
  else
  console.log(`Board tools (${INPUT_TOOL_NAMES.length} tools) configured for Claude Code${extra.length ? ` and ${extra.join(', ')}` : `. Codex is optional and was skipped (${codexSkipReason ?? 'not installed'})`}.`);
  if (notInHome.length) console.log(`Skills home found, but ${join(skillsHome.path, 'board')} lacks: ${notInHome.join(', ')}. Link that folder to the Board's skills folder, then run setup again.`);
  console.log('Reconnect MCP tools in existing sessions.');
  return { configured, skipped, tools: [...INPUT_TOOL_NAMES], credential, helper, origin };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  refuseInLinkedWorktree(fileURLToPath(new URL('..', import.meta.url))); // First effect: a linked worktree never installs.
  try { installInputTools(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
