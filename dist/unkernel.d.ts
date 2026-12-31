import { TinyFS } from "./tinyfs.js";
type MaybePromise<T> = T | Promise<T>;
export declare const ERRNO: Readonly<Record<string, number>>;
export declare class FsError extends Error {
    readonly code: string;
    readonly errno: number;
    constructor(code: string, message?: string);
}
export type FsFileType = "file" | "dir" | "symlink";
export interface FsAttr {
    type: FsFileType;
    mode?: number;
    size?: number;
    uid?: number;
    gid?: number;
    nlink?: number;
    atimeMs?: number;
    mtimeMs?: number;
    ctimeMs?: number;
    ino?: number;
    dev?: number;
    version?: number;
}
export interface FsDirEntry {
    name: string;
    type: FsFileType;
    ino?: number;
    dev?: number;
}
export interface FsSetAttr {
    mode?: number;
    uid?: number;
    gid?: number;
    size?: number;
    atimeMs?: number;
    mtimeMs?: number;
}
export interface FsStatFs {
    bsize?: number;
    blocks?: number;
    bfree?: number;
    bavail?: number;
    files?: number;
    ffree?: number;
    namelen?: number;
}
export interface FsOpenFlags {
    read: boolean;
    write: boolean;
    truncate: boolean;
    append: boolean;
}
export interface FsFile {
    read(offset: number, length: number): MaybePromise<Uint8Array>;
    write?(offset: number, data: Uint8Array): MaybePromise<number>;
    getattr?(): MaybePromise<FsAttr>;
    setattr?(attr: FsSetAttr): MaybePromise<void>;
    fsync?(): MaybePromise<void>;
    close?(): MaybePromise<void>;
}
export interface Fs {
    getattr(path: string): MaybePromise<FsAttr>;
    readdir(path: string): MaybePromise<FsDirEntry[]>;
    open(path: string, flags: FsOpenFlags): MaybePromise<FsFile>;
    create?(path: string, mode: number, flags?: Pick<FsOpenFlags, "append">): MaybePromise<FsFile>;
    mkdir?(path: string, mode: number): MaybePromise<void>;
    symlink?(path: string, target: string): MaybePromise<void>;
    readlink?(path: string): MaybePromise<string>;
    remove?(path: string, dir: boolean): MaybePromise<void>;
    rename?(from: string, to: string): MaybePromise<void>;
    link?(target: string, path: string): MaybePromise<void>;
    setattr?(path: string, attr: FsSetAttr): MaybePromise<void>;
    statfs?(): MaybePromise<FsStatFs>;
}
export declare function createUnkernelFs(tfs: TinyFS): Fs;
export default createUnkernelFs;
