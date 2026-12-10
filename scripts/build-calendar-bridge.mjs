#!/usr/bin/env node
// Build only. Never install, start a service, or request Calendar access.
import { execFileSync } from 'node:child_process';
import { mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signingIdentity } from './calendar-bridge-signing.mjs';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, 'native/CalendarBridge');
const app = join(source, 'build/Master Board Calendars.app');
if (process.platform !== 'darwin') throw Error('The EventKit bridge requires macOS 14 or later.');
mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
copyFileSync(join(source, 'Info.plist'), join(app, 'Contents/Info.plist'));
execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-swift-version', '5', '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx14.0`,
  '-framework', 'AppKit', '-framework', 'EventKit', join(source, 'Format.swift'), join(source, 'main.swift'), '-o', join(app, 'Contents/MacOS/CalendarBridge')], { stdio: 'inherit' });
// #330: sign with a stable "Apple Development" identity when one exists, so macOS keeps the Calendar permission
// across rebuilds (an ad hoc signature changes with every binary). Ad hoc only when there is none.
const listing = (() => { try { return execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }); } catch { return ''; } })();
const identity = signingIdentity(listing);
console.log(identity === '-' ? 'Signing ad hoc: no valid Apple Development identity.' : `Signing with Apple Development identity ${identity}.`);
execFileSync('/usr/bin/codesign', ['--force', '--sign', identity, '--identifier', 'local.masterboard.calendars', app], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--verify', '--strict', app], { stdio: 'inherit' });
console.log(app);
