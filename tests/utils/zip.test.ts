import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { crc32, zipStore } from "../../src/utils/zip";

const bytes = (text: string) => new TextEncoder().encode(text);

test("crc32 matches the standard check value", () => {
  expect(crc32(bytes("123456789"))).toBe(0xcbf43926);
  expect(crc32(new Uint8Array())).toBe(0);
});

/** Reads a stored archive back through its central directory. */
function readZip(buffer: Uint8Array) {
  const view = new DataView(buffer.buffer, buffer.byteOffset);
  const end = buffer.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files: { name: string; data: Uint8Array; crc: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    expect(view.getUint16(at + 10, true)).toBe(0); // Stored
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const offset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(
      buffer.subarray(at + 46, at + 46 + nameLength)
    );
    expect(view.getUint32(offset, true)).toBe(0x04034b50);
    const local = offset + 30 + view.getUint16(offset + 26, true);
    files.push({ name, crc, data: buffer.subarray(local, local + size) });
    at += 46 + nameLength;
  }
  return files;
}

test("stored archives round-trip names, contents and checksums", async () => {
  const entries = [
    { name: "page-1.png", data: bytes("first page") },
    { name: "páge-2.png", data: new Uint8Array([0, 255, 1, 254]) },
  ];
  const blob = zipStore(entries, new Date(2026, 11, 9, 10, 30, 0));
  expect(blob.type).toBe("application/zip");
  const files = readZip(new Uint8Array(await blob.arrayBuffer()));
  expect(files.map(({ name }) => name)).toEqual(["page-1.png", "páge-2.png"]);
  files.forEach((file, index) => {
    expect([...file.data]).toEqual([...entries[index].data]);
    expect(file.crc).toBe(crc32(entries[index].data));
  });
  // Stored data is not deflated.
  expect(() => inflateRawSync(files[0].data)).toThrow();
});

test("the system unzip accepts the archive", async () => {
  const blob = zipStore([{ name: "a.txt", data: bytes("hello") }]);
  const path = join(tmpdir(), `zip-test-${process.pid}.zip`);
  writeFileSync(path, new Uint8Array(await blob.arrayBuffer()));
  const result = spawnSync("unzip", ["-t", path], { encoding: "utf8" });
  rmSync(path);
  expect(result.stdout).toContain("No errors detected");
});
