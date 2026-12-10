import type { GuideSelection } from './adapter.js';
interface CropChannel {
    bufferedAmount?: number;
    readyState: string;
    send(data: string): void;
}
export declare class RealtimeCropChannel {
    private readonly pending;
    receive(event: Record<string, unknown>): void;
    submit(channel: CropChannel, selection: GuideSelection, peerMax: number | undefined, signal: AbortSignal): Promise<boolean>;
}
export {};
//# sourceMappingURL=crop-channel.d.ts.map