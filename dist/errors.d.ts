declare class SyncError extends Error {
    static [Symbol.hasInstance](value: unknown): boolean;
}
export declare class SyncConcurrentError extends SyncError {
    constructor(message: string);
}
export declare class SyncSafetyError extends SyncError {
    constructor(message: string);
}
export declare class SyncVerificationError extends SyncError {
    constructor(message: string);
}
export {};
