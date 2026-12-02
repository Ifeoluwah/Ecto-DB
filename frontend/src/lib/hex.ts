export const BYTES_PER_ROW = 16;

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hexByte(b: number): string {
  return b.toString(16).toUpperCase().padStart(2, "0");
}

export function offsetLabel(offset: number): string {
  return offset.toString(16).toUpperCase().padStart(8, "0");
}

/** Printable ASCII (0x20–0x7E) is shown as itself; everything else as ".". */
export function asciiChar(b: number): string {
  return b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
}

export function rowCount(size: number): number {
  return Math.ceil(size / BYTES_PER_ROW);
}
