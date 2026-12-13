import type { IncomingMessage, ServerResponse } from "node:http";
import type { StaticCatalog, SaveKey } from "@web-visual-novel/player";
export function saveKeyFor(
  catalog: StaticCatalog,
  profileKey: string,
  versionId: string,
): SaveKey | null;
export function createCloudHandler(options: {
  filename: string;
  origin: string;
  authorize(
    req: IncomingMessage,
    versionId: string,
  ): SaveKey | null | Promise<SaveKey | null>;
  maxRevisions?: number;
}): {
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  close(): void;
};
