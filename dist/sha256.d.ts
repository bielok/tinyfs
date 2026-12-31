export declare class Sha256 {
    private state;
    private buffer;
    private bufferLength;
    private bytesHashed;
    update(data: Uint8Array): this;
    digestHex(): string;
}
export declare function sha256Hex(data: Uint8Array): Promise<string>;
export declare function sha256Chunks(chunks: Iterable<Uint8Array>): string;
