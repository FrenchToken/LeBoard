import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Runtime } from './config';
import type { AgentChannel } from './channel';
import type { AgentRooms, RoomTransport } from './rooms';
import type { NativeChat } from './native-chat';

export const ROOM_TOOLS = ['board_room_read', 'board_room_post', 'board_room_needs_you'];
/** A group fork replies normally: its reply is the post. It only reads older messages. */
export const ROOM_FORK_TOOLS = ['board_room_read', 'board_room_needs_you'];
/** The tools a connection file grants: a fork's file carries `readOnly`. */
export function roomToolNames(config: string): string[] {
  try { return JSON.parse(readFileSync(config, 'utf8')).readOnly === true ? ROOM_FORK_TOOLS : ROOM_TOOLS; } catch { return ROOM_TOOLS; }
}
export function roomMcpServer(config: string) {
  return { command: process.execPath, args: [resolve(import.meta.dirname, '../scripts/agent.mjs'), '--config', config, 'mcp'] };
}
export function roomCodexConfig(config: string) {
  return `mcp_servers.master_board_rooms=${JSON.stringify({ ...roomMcpServer(config), required: true, enabled_tools: roomToolNames(config), tools: Object.fromEntries(roomToolNames(config).map(name => [name, { approval_mode: 'approve' }])) }).replace(/"([a-z_]+)":/g, '$1 = ')}`;
}
/** Only the existing NativeChat transport can continue a room member. No coordination workers are created. */
export function nativeRoomTransport(chat: NativeChat, demo = false): RoomTransport {
  return {
    wake: async (id, text, requestId) => {
      if (demo) return 'unreachable';
      try { await chat.acceptRoom(id, { text, requestId }); return 'queued'; }
      catch { return chat.knows(id,requestId)?'queued':'unreachable'; }
    },
    status: (id, requestId) => {
      const state=chat.roomWakeStatus(id,requestId);
      // A permanently refused queue entry cannot remain able to run after its room slot is released.
      if(state==='unreachable')chat.withdraw(id,requestId);
      return state;
    },
    withdraw: (id, requestId) => chat.withdraw(id, requestId),
    turn: (id, requestId) => chat.turnReply(id, requestId),
    stop: (id, requestId) => chat.stopRequest(id, requestId),
    // A wake held in the chat's queue has not reached the session: the member shows "Not delivered" with the hold (#279).
    error: (id, requestId) => chat.waitingCode(id, requestId),
    delivery: (id, requestId) => { const code = chat.waitingCode(id, requestId); return code ? { delivered: false, code, via: 'board' } : { delivered: true, code: null, via: 'board' }; },
  };
}
/** Private connection files belong to the existing native session, not to a room or a new agent process. */
export class RoomToolConnections {
  private preparing = new Map<string, Promise<string | null>>();
  constructor(private runtime: Runtime, private channel: AgentChannel, private rooms: AgentRooms) {}
  config(id: string): Promise<string | null> {
    if (!this.rooms.hasMember(id) || this.runtime.demo) return Promise.resolve(null);
    const pending = this.preparing.get(id);
    if (pending) return pending;
    const result = this.prepare(id).finally(() => this.preparing.delete(id));
    this.preparing.set(id, result); return result;
  }
  private async prepare(id: string) {
    const directory = join(this.runtime.dataDir, 'agents', 'room-tools');
    const file = join(directory, `${createHash('sha256').update(id).digest('hex')}.json`);
    const url = `http://127.0.0.1:${this.runtime.port}`;
    // A fork belongs to one group: its file names that group and grants only board_room_read.
    const forkRoom = this.rooms.forkRoom(id);
    try {
      const prior = JSON.parse(await readFile(file, 'utf8'));
      if (prior.url === url && prior.nativeId === id.split(':')[1] && prior.roomsOnly === true && (prior.roomId ?? null) === forkRoom && typeof prior.token === 'string' && this.channel.roomActor(this.channel.authenticate(prior.token) ?? '') === id) return file;
    } catch { /* A new session gets a private credential below. */ }
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const token = this.channel.roomToolToken(id, 'Room member');
    await writeFile(file, JSON.stringify({ url, token, nativeId: id.split(':')[1], roomsOnly: true, ...(forkRoom ? { roomId: forkRoom, readOnly: true } : {}) }), { mode: 0o600 });
    return file;
  }
}
