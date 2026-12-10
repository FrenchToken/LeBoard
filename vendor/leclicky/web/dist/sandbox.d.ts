import { type ControlResult, type SandboxCommand, type SandboxControl, type SandboxSpec, type VisualManifest } from '@leclicky/core/visual';
export type SandboxTheme = 'light' | 'dark';
export type ParentToChildPayload = {
    type: 'init';
    spec: SandboxSpec;
    theme: SandboxTheme;
} | {
    type: 'theme';
    theme: SandboxTheme;
} | {
    type: 'command';
    command: SandboxCommand;
};
export type ChildToParentPayload = {
    type: 'ready';
} | {
    type: 'applied';
    replyTo: number;
    values: Record<string, number | boolean>;
    activeStep: number | null;
    highlightedId: string | null;
} | {
    type: 'interaction';
    id: string;
    value: number | boolean;
} | {
    type: 'resize';
    height: number;
} | {
    type: 'fault';
    code: string;
};
export declare const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;";
export declare const SANDBOX_MIN_HEIGHT = 160;
export declare const SANDBOX_MAX_HEIGHT = 560;
export declare const SANDBOX_HANDSHAKE_TIMEOUT_MS = 2000;
export declare const SANDBOX_COMMAND_TIMEOUT_MS = 1500;
export declare const SANDBOX_RESIZE_MIN_DELTA = 2;
export declare const SANDBOX_RESIZE_MIN_INTERVAL_MS = 100;
export declare const SANDBOX_MAX_ENVELOPE_BYTES: number;
export interface SandboxMountOptions {
    generation?: number;
    theme?: SandboxTheme;
    handshakeTimeoutMs?: number;
    commandTimeoutMs?: number;
    onReady?: () => void;
    onChange?: () => void;
    onFault?: (code: string) => void;
    /** Optional custom channel generator for deterministic tests. */
    channelId?: string;
}
export interface SandboxController {
    readonly channel: string;
    readonly generation: number;
    isReady(): boolean;
    isFaulted(): boolean;
    setTheme(theme: SandboxTheme): void;
    apply(command: SandboxCommand): Promise<ControlResult>;
    getManifest(): Extract<VisualManifest, {
        kind: 'sandbox';
    }>;
    onChange(listener: () => void): () => void;
    destroy(): void;
}
export declare function generateSandboxChannel(): string;
export declare function detectBoardTheme(): SandboxTheme;
export declare function buildInitialSandboxValues(controls: SandboxControl[]): Record<string, number | boolean>;
/**
 * Pure helper validating a control value against the declared SandboxSpec control bounds.
 */
export declare function isValidControlValue(control: SandboxControl, value: number | boolean): boolean;
/**
 * Builds the audited SDK-owned srcdoc HTML. Never interpolates model strings —
 * embeds ONLY the SDK-generated hex channel ID and positive safe-integer generation.
 */
export declare function buildSandboxSrcdoc(channel: string, generation: number): string;
/**
 * Mounts an isolated interactive Sandbox inside `container`.
 * Renders an accessible title/description outside the iframe as a permanent fallback.
 */
export declare function mountInteractiveSandbox(container: HTMLElement, rawSpec: SandboxSpec, options?: SandboxMountOptions): SandboxController;
//# sourceMappingURL=sandbox.d.ts.map