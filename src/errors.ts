// Shared error types. `Symbol.hasInstance` makes `instanceof` work even when
// subpath bundles contain separate copies of these classes.

class SyncError extends Error
{
    static override [Symbol.hasInstance] (value : unknown) : boolean
    {
        return value instanceof Error && value.name === (this as any).name;
    }
}

export class SyncConcurrentError extends SyncError
{
    constructor (message : string)
    {
        super(message);
        this.name = "SyncConcurrentError";
    }
}

export class SyncSafetyError extends SyncError
{
    constructor (message : string)
    {
        super(message);
        this.name = "SyncSafetyError";
    }
}

export class SyncVerificationError extends SyncError
{
    constructor (message : string)
    {
        super(message);
        this.name = "SyncVerificationError";
    }
}
