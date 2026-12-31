import { test, expect, describe } from "bun:test";
import { Sha256, sha256Chunks } from "../src/sha256.ts";

async function ref (data : Uint8Array) : Promise<string>
{
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", data as unknown as BufferSource));
    return Array.from(d).map(b => b.toString(16).padStart(2, "0")).join("");
}

describe("incremental SHA-256", () => {
    test("matches WebCrypto across block boundaries and chunk splits", async () => {
        const lengths = [0, 1, 2, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 65537];

        for (const len of lengths)
        {
            const data = new Uint8Array(len);
            for (let i = 0; i < len; i++) data[i] = (i * 31 + 7) & 0xff;

            const expected = await ref(data);
            expect(sha256Chunks([data])).toBe(expected);

            for (const split of [1, 7, 32, 63, 64, 65, 128])
            {
                const h = new Sha256();
                for (let i = 0; i < data.length; i += split)
                    h.update(data.subarray(i, i + split));
                expect(h.digestHex()).toBe(expected);
            }
        }
    });
});
