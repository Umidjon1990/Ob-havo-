import test from "node:test";
import assert from "node:assert/strict";
import { decodeBotFileId } from "./tg-file-id";

function rleEncode(data: Buffer): Buffer {
  const out: number[] = [];
  let zeros = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0) { zeros++; continue; }
    if (zeros) { out.push(0, zeros); zeros = 0; }
    out.push(data[i]);
  }
  if (zeros) out.push(0, zeros);
  return Buffer.from(out);
}

test("decodes a legacy sticker file_id", () => {
  const f = decodeBotFileId("CAADBAADyg4AAvLQYAEYD4F7vcZ43AI");
  assert.equal(f.type, "sticker");
  assert.equal(f.dcId, 4);
  assert.equal(f.fileReference.length, 0);
});

test("decodes a current (v4) video file_id with a file reference", () => {
  const ref = Buffer.from("01000002a1665f2d3c8e9a0b1c2d3e4f5061728394", "hex");
  const head = Buffer.alloc(8);
  head.writeInt32LE(4 | (1 << 25), 0); // video + file reference flag
  head.writeInt32LE(2, 4); // dc 2
  const pad = (4 - ((1 + ref.length) % 4)) % 4;
  const tl = Buffer.concat([Buffer.from([ref.length]), ref, Buffer.alloc(pad)]);
  const ids = Buffer.alloc(16);
  ids.writeBigInt64LE(5436781234567890123n, 0);
  ids.writeBigInt64LE(-1234567890123456789n, 8);
  const raw = Buffer.concat([head, tl, ids, Buffer.from([54, 4])]);
  const fileId = rleEncode(raw).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const f = decodeBotFileId(fileId);
  assert.equal(f.type, "video");
  assert.equal(f.dcId, 2);
  assert.deepEqual(f.fileReference, ref);
  assert.equal(f.id, 5436781234567890123n);
  assert.equal(f.accessHash, -1234567890123456789n);
});
