export interface VerifiedSpeechOptions {
    onStart?: () => void;
    onEnd?: () => void;
    onBlocked?: (error?: unknown) => void;
    echoGuardTailMs?: number;
    onEchoGuardChange?: (active: boolean) => void;
}
export declare function stopVerifiedSpeech(): void;
export declare function rdvReviewAction(text: string): 'add_question' | 'check_question' | undefined;
export declare function conversationalReply(text: string): string | undefined;
export declare function allowsDirectGuideResponse(text: string): boolean;
export declare const VERIFICATION_UNAVAILABLE = "Non \u00E9tabli dans le dossier. La v\u00E9rification est indisponible.";
export declare const NOT_FOUND_IN_RECORD = "Je n\u2019ai pas trouv\u00E9 cette information dans votre dossier.";
/** Split arbitrary verified speech on sentence boundaries without dropping any text. */
export declare function splitSpeechChunks(text: string, maxChars?: number): string[];
/** Test helper to reset cooldown state cleanly. */
export declare function resetTtsCooldown(): void;
/**
 * Call synchronously inside a user tap/click handler so iOS Safari allows
 * subsequent async audio playback even while a WebRTC getUserMedia mic track is open.
 */
export declare function primeVerifiedAudio(): void;
/** Display the exact text first. Keep the echo guard tied to actual audio on either playback path. */
export declare function playVerifiedText(text: string, signal: AbortSignal, display?: (text: string) => void, options?: VerifiedSpeechOptions): Promise<void>;
//# sourceMappingURL=speech.d.ts.map