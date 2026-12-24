export type CasVersion = { name: string; fileId: string; bytes: number; sha1: string | null };
export const versionKey = (version: CasVersion) => JSON.stringify([version.name, version.fileId, version.bytes, version.sha1]);
const MAX_BYTES = 32 * 1024 ** 2, MAX_ENTRIES = 128, TTL_MS = 60_000;

/** Process-local verified bytes only; object existence is deliberately never cached. */
export class VerifiedCasBodies {
  private readonly entries = new Map<string, { bytes: Buffer; expires: number }>();
  private size = 0;
  private drop(key: string) {
    const entry = this.entries.get(key);
    if (entry) { this.size -= entry.bytes.length; this.entries.delete(key); }
  }
  get(version: CasVersion) {
    const key = versionKey(version), entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) { this.drop(key); return undefined; }
    this.entries.delete(key); this.entries.set(key, entry);
    return Buffer.from(entry.bytes);
  }
  put(version: CasVersion, bytes: Buffer) {
    if (bytes.length > MAX_BYTES) return;
    const key = versionKey(version);
    this.drop(key);
    for (const [k, value] of this.entries) if (value.expires <= Date.now()) this.drop(k);
    while (this.entries.size >= MAX_ENTRIES || this.size + bytes.length > MAX_BYTES) this.drop(this.entries.keys().next().value!);
    this.entries.set(key, { bytes: Buffer.from(bytes), expires: Date.now() + TTL_MS });
    this.size += bytes.length;
  }
}
