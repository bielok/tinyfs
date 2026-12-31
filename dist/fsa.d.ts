import type { SyncReplica } from "./sync.js";
export interface FSAReplicaOptions {
    id?: string;
    /** Set true on case-sensitive volumes (most Linux). Defaults to false. */
    caseSensitive?: boolean;
    normalizeUnicode?: boolean;
    /** Defaults to true on Windows, false elsewhere. */
    windowsNames?: boolean;
    /**
     * Skip re-hashing unchanged files by trusting size+lastModified. Off by
     * default: an external edit can preserve both, and hashing is the only
     * reliable change detector FSA offers.
     */
    trustFileMetadata?: boolean;
}
export declare function createFSAReplica(root: FileSystemDirectoryHandle, opts?: FSAReplicaOptions): SyncReplica;
export declare function ensurePermission(handle: FileSystemDirectoryHandle, mode?: "read" | "readwrite"): Promise<boolean>;
export declare function saveDirectoryHandle(key: string, handle: FileSystemDirectoryHandle): Promise<void>;
export declare function loadDirectoryHandle(key: string): Promise<FileSystemDirectoryHandle | null>;
export default createFSAReplica;
