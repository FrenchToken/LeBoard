/** 32-bit FNV-1a hash of a string (UTF-16 code units). */
export declare function hashString(s: string): number;
/** mulberry32 PRNG: returns a function yielding floats in [0, 1). */
export declare function mulberry32(seed: number): () => number;
export interface SeededRandom {
    /** float in [0, 1) */
    next(): number;
    /** float in [min, max) */
    range(min: number, max: number): number;
    /** float in [center − spread, center + spread) */
    jitter(center: number, spread: number): number;
    /** integer in [min, max] */
    int(min: number, max: number): number;
}
/** PRNG seeded by a string (e.g. an OverlayCommand id). Same seed → same sequence. */
export declare function seededRandom(seed: string): SeededRandom;
//# sourceMappingURL=seeded-random.d.ts.map