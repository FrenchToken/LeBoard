import type { ToolSpec, VoiceEvent, VoiceMode } from '../../shared/contracts.js';
export type AudioToRendererMessage = {
    type: 'connect';
    clientSecret: string;
    callsUrl: string;
    model: string;
    voice?: string;
    instructions: string;
    mode: VoiceMode;
    tools: ToolSpec[];
} | {
    type: 'disconnect';
} | {
    type: 'start-talking';
} | {
    type: 'stop-talking';
} | {
    type: 'tool-output';
    callId: string;
    output: Record<string, unknown>;
    triggerResponse?: boolean;
} | {
    type: 'send-text';
    text: string;
} | {
    type: 'speak-ack';
    text: string;
} | {
    type: 'interrupt';
    itemId?: string;
    playedMs: number;
};
export type AudioFromRendererMessage = {
    type: 'voice-event';
    event: VoiceEvent;
} | {
    type: 'connect-result';
    ok: boolean;
    error?: string;
} | {
    type: 'mic-level';
    level: number;
};
export interface RealtimeClientEvent {
    type: string;
    [key: string]: unknown;
}
export declare function buildTurnDetection(mode: VoiceMode): Record<string, unknown> | null;
export declare function buildSessionUpdateEvent(opts: {
    instructions: string;
    mode: VoiceMode;
    voice?: string;
    tools: ToolSpec[];
}): RealtimeClientEvent;
/** Toggle mode stop-talking: commit buffered user audio and request a response. */
export declare function buildStopTalkingEvents(): RealtimeClientEvent[];
/**
 * D9 WebRTC manual interruption:
 * - send `response.cancel` if a response is active
 * - send `output_audio_buffer.clear` if playback is ongoing
 * - NEVER send `conversation.item.truncate` on WebRTC (clearing already truncates)
 */
export declare function buildWebRtcInterruptEvents(state: {
    responseActive: boolean;
    audioPlaying: boolean;
}): RealtimeClientEvent[];
export declare function buildToolOutputEvents(callId: string, output: Record<string, unknown>, triggerResponse?: boolean): RealtimeClientEvent[];
/** D8: short out-of-band spoken acknowledgement when thinking exceeds 1.2 s. */
export declare function buildSpeakAckEvent(text: string): RealtimeClientEvent;
export declare function buildSendTextEvents(text: string): RealtimeClientEvent[];
export interface RealtimeServerEvent {
    type: string;
    [key: string]: unknown;
}
export interface RealtimeMapperState {
    readyEmitted: boolean;
    responseActive: boolean;
    audioPlaying: boolean;
    currentResponseId?: string;
    currentItemId?: string;
}
export declare class RealtimeEventMapper {
    private readonly now;
    private state;
    constructor(now?: () => number);
    getState(): Readonly<RealtimeMapperState>;
    reset(): void;
    map(raw: unknown): VoiceEvent[];
    private resolveItemId;
}
//# sourceMappingURL=events.d.ts.map