// Decodes a Bot API file_id into the MTProto document location it names.
// Format (tdlib FileId): urlsafe base64 -> zero run-length decoding -> little
// endian fields: type (with flags), dc id, optional file reference, id, hash.
const FILE_REFERENCE_FLAG = 1 << 25;
const WEB_LOCATION_FLAG = 1 << 24;

export const FILE_TYPES = [
  "thumbnail", "chat_photo", "photo", "voice", "video", "document", "encrypted",
  "temp", "sticker", "audio", "animation", "encrypted_thumbnail", "wallpaper",
  "video_note", "secure_raw", "secure", "background", "document_as_file",
] as const;

export interface DecodedFileId {
  type: string;
  typeId: number;
  dcId: number;
  fileReference: Buffer;
  id: bigint;
  accessHash: bigint;
}

function base64UrlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function rleDecode(data: Buffer): Buffer {
  const out: number[] = [];
  let zero = false;
  for (let k = 0; k < data.length; k++) {
    const byte = data[k];
    if (zero) {
      for (let i = 0; i < byte; i++) out.push(0);
      zero = false;
    } else if (byte === 0) {
      zero = true;
    } else {
      out.push(byte);
    }
  }
  return Buffer.from(out);
}

export function decodeBotFileId(fileId: string): DecodedFileId {
  const raw = rleDecode(base64UrlDecode(fileId));
  if (raw.length < 4) throw new Error("file_id juda qisqa");
  const version = raw[raw.length - 1];
  const body = raw.subarray(0, version >= 4 ? raw.length - 2 : raw.length - 1);
  let pos = 0;
  const int32 = () => { const v = body.readInt32LE(pos); pos += 4; return v; };
  const int64 = () => { const v = body.readBigInt64LE(pos); pos += 8; return v; };
  const tlBytes = () => {
    let len = body[pos], header = 1;
    if (len === 254) { len = body[pos + 1] | (body[pos + 2] << 8) | (body[pos + 3] << 16); header = 4; }
    const start = pos + header, value = Buffer.from(body.subarray(start, start + len));
    pos = start + len;
    pos += (4 - ((header + len) % 4)) % 4;
    return value;
  };
  const typeWithFlags = int32();
  const typeId = typeWithFlags & ~(FILE_REFERENCE_FLAG | WEB_LOCATION_FLAG);
  const dcId = int32();
  if (typeWithFlags & WEB_LOCATION_FLAG) throw new Error("web fayl manzili qo‘llab-quvvatlanmaydi");
  const fileReference = typeWithFlags & FILE_REFERENCE_FLAG ? tlBytes() : Buffer.alloc(0);
  const id = int64();
  const accessHash = int64();
  return { type: FILE_TYPES[typeId] ?? `type_${typeId}`, typeId, dcId, fileReference, id, accessHash };
}
