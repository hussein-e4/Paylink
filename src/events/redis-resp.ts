/**
 * Minimal Redis Serialization Protocol (RESP2) encoder/decoder over TCP.
 * Keeps broker integration dependency-free while speaking real Redis wire protocol.
 */
export function encodeRespCommand(parts: string[]): string {
  const chunks = [`*${parts.length}\r\n`];
  for (const part of parts) {
    const bytes = Buffer.byteLength(part, 'utf8');
    chunks.push(`$${bytes}\r\n${part}\r\n`);
  }
  return chunks.join('');
}

export type RespValue = string | number | null | RespValue[];

export function decodeRespFrames(buffer: Buffer): { frames: RespValue[]; rest: Buffer } {
  const frames: RespValue[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const parsed = parseAt(buffer, offset);
    if (!parsed) break;
    frames.push(parsed.value);
    offset = parsed.next;
  }
  return { frames, rest: buffer.subarray(offset) };
}

function parseAt(buf: Buffer, offset: number): { value: RespValue; next: number } | null {
  if (offset >= buf.length) return null;
  const prefix = String.fromCharCode(buf[offset]);
  const lineEnd = buf.indexOf('\r\n', offset);
  if (lineEnd === -1) return null;

  const line = buf.subarray(offset + 1, lineEnd).toString('utf8');
  if (prefix === '+' || prefix === '-') return { value: line, next: lineEnd + 2 };
  if (prefix === ':') return { value: Number(line), next: lineEnd + 2 };

  if (prefix === '$') {
    const len = Number(line);
    if (len === -1) return { value: null, next: lineEnd + 2 };
    const start = lineEnd + 2;
    const end = start + len;
    if (buf.length < end + 2) return null;
    return { value: buf.subarray(start, end).toString('utf8'), next: end + 2 };
  }

  if (prefix === '*') {
    const count = Number(line);
    if (count === -1) return { value: null, next: lineEnd + 2 };
    const items: RespValue[] = [];
    let cursor = lineEnd + 2;
    for (let i = 0; i < count; i++) {
      const item = parseAt(buf, cursor);
      if (!item) return null;
      items.push(item.value);
      cursor = item.next;
    }
    return { value: items, next: cursor };
  }

  return null;
}
