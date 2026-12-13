import type {
  CloudPort,
  Snapshot,
  SaveKey,
} from "@web-visual-novel/player/saves";
export function httpCloud(): CloudPort;
export function encodeSnapshot(input: Snapshot): {
  schema: 1;
  pilot: string;
  files: { path: string; data: string; mtime?: number }[];
};
export function verifySnapshot(
  raw: unknown,
  key: SaveKey,
  digest: string,
): Promise<Snapshot>;
