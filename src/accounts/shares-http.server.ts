import { shareContract } from "../api/contracts/shares";
import { registerJsonRoute } from "../api/route.server";
import { brand } from "../brand";
import { getConnInfo } from "@hono/node-server/conninfo";
import { randomUUID } from "node:crypto";
import type { AccountService } from "./service.server.ts";
import { AccountError } from "./errors.server.ts";
import type { SaveFile } from "./saves.server.ts";
import { zipFiles } from "./share-zip.server.ts";
import { TransferBudget } from "./share-transfer.server.ts";
export function mountShares(service: AccountService) {
  const { app, player, sharing, claims, withLock } = service;
  if (!sharing || !claims) return;
  const budget = new TransferBudget();
  const peer = (c: Parameters<typeof player>[0]) => {
    try {
      return getConnInfo(c).remote.address ?? "127.0.0.1";
    } catch {
      return "127.0.0.1";
    }
  };
  app.use("/api/public/*", async (_c, next) => {
    await sharing.catalog.refresh();
    return next();
  });
  registerJsonRoute(app, shareContract.publicWorkShares, async (c) =>
    c.json(
      (await sharing.listPublic(
        c.req.param("work")!,
        c.req.query("versionId"),
        c.req.query("cursor"),
        c.req.query("progress"),
      )),
    ),
  );
  registerJsonRoute(app, shareContract.publicShareGet, async (c) => {
    const row = (await sharing.row(c.req.param("id")!));
    if (row.mode !== "public") throw new AccountError(404, "SHARE_UNAVAILABLE");
    return c.json((await sharing.inspect(c.req.param("id")!)));
  });
  registerJsonRoute(app, shareContract.shareInspect, async (c, requestInput) => {
    (await sharing.limit("inspect:" + peer(c), 120, 600_000));
    (await sharing.limit("inspect-global", 3000, 600_000));
    await sharing.catalog.refresh();
    const body = requestInput.body;
    return c.json((await sharing.inspect(c.req.param("id")!, body.secret)));
  });
  registerJsonRoute(app, shareContract.sharesOwn, async (c) => {
    const { session } = await player(c);
    await sharing.catalog.refresh().catch(() => {});
    return c.json((await sharing.listOwn(session.user.id, c.req.query("cursor"))));
  });
  registerJsonRoute(app, shareContract.shareCreate, async (c, requestInput) => {
    const { session } = await player(c, true);
    await sharing.catalog.refresh(true);
    return c.json(await sharing.create(session.user.id, requestInput.body), 201);
  }, { invalidCode: "SHARE_TEXT_INVALID" });
  registerJsonRoute(app, shareContract.shareEdit, async (c, requestInput) => {
    const { session } = await player(c, true),
      b = requestInput.body;
    await sharing.catalog.refresh(true);
    (await sharing.edit(session.user.id, c.req.param("id")!, b.revision, b));
    return c.json({ ok: true });
  }, { invalidCode: "SHARE_TEXT_INVALID" });
  registerJsonRoute(app, shareContract.shareRevoke, async (c) => {
    const { session } = await player(c, true);
    (await sharing.revoke(session.user.id, c.req.param("id")!));
    return c.json({ ok: true });
  });
  registerJsonRoute(app, shareContract.shareClaim, async (c, requestInput) => {
    const { session } = await withLock(async () => (await player(c)));
    const release = budget.acquire(session.user.id, peer(c));
    try {
      await sharing.catalog.refresh(true);
      return c.json(
        await claims.claim(
          session.user.id,
          async () => {
            const current = await player(c);
            if (current.session.user.id !== session.user.id)
              throw new AccountError(409, "IDENTITY_CHANGED");
          },
          requestInput.body,
          withLock,
        ),
      );
    } finally {
      release();
    }
  });
  registerJsonRoute(app, shareContract.shareClaimStatus, async (c) => {
    const { session } = await player(c);
    return c.json(await claims.status(session.user.id, c.req.param("request")!));
  });
  registerJsonRoute(app, shareContract.shareReport, async (c, requestInput) => {
    const { session } = await player(c);
    const b = requestInput.body;
    await sharing.catalog.refresh();
    (await sharing.report(session.user.id, b.shareId, b.secret, b.reason));
    return c.json({ ok: true });
  });
  app.post("/api/me/share-downloads", async (c) => {
    const { session } = await withLock(async () => (await player(c))),
      input = await c.req.json<Record<string, unknown>>();
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        typeof input.shareId !== "string" ||
        (input.name !== undefined && typeof input.name !== "string") ||
        (input.secret != null && typeof input.secret !== "string"))
      throw new AccountError(400, "SHARE_INVALID");
    const shareId = input.shareId;
    const secret = input.secret ?? undefined;
    await sharing.catalog.refresh(true);
    const release = budget.acquire(session.user.id, peer(c));
    let owner = "",
      lease = "";
    try {
      const view = await withLock(async () => {
        const source = (await sharing.authorize(shareId, secret));
        owner = String(source.owner);
        const files = JSON.parse(String(source.files)) as SaveFile[];
        lease = (await sharing.leaseDownload(owner, files));
        return (await sharing.inspect(shareId, secret));
      });
      const selected =
        input.name === undefined
          ? view.files
          : view.files.filter((f) => f.name === input.name);
      if (!selected.length) throw new AccountError(404, "NOT_FOUND");
      const check = async () => {
        await sharing.catalog.refresh();
        await withLock(async () => {
          const current = await player(c);
          if (
            current.session.user.id !== session.user.id ||
            c.req.raw.signal.aborted
          )
            throw new AccountError(409, "IDENTITY_CHANGED");
          (await sharing.authorize(shareId, secret));
        });
      };
      async function* files() {
        if (input.name === undefined)
          yield {
            name: "manifest.json",
            bytes: Buffer.from(
              JSON.stringify({
                format: "wg-shared-save-v1",
                work: view.work,
                version: view.version,
                compatibility: view.compatibility,
                metadataBasis: view.metadataBasis,
                files: view.files,
              }),
            ),
          };
        for (const file of selected) {
          await check();
          yield {
            name: "files/" + file.name,
            bytes: await sharing!.saves.readBlob(owner, file),
          };
        }
      }
      const chunks =
        input.name === undefined
          ? zipFiles(files())
          : (async function* () {
              for await (const f of files())
                for (let p = 0; p < f.bytes.length; p += 65536)
                  yield f.bytes.subarray(p, p + 65536);
            })();
      let finished = false;
      const cleanup = async () => {
        if (finished) return;
        finished = true;
        await withLock(async () => (await sharing.releaseDownload(lease)));
        release();
      };
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            await check();
            const item = await chunks.next();
            if (item.done) {
              controller.close();
              await cleanup();
            } else {
              await budget.pace(item.value.byteLength);
              controller.enqueue(item.value);
            }
          } catch (error) {
            controller.error(error);
            await cleanup();
          }
        },
        async cancel() {
          await chunks.return(undefined);
          await cleanup();
        },
      });
      c.header(
        "Content-Type",
        input.name === undefined
          ? "application/zip"
          : "application/octet-stream",
      );
      c.header(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(input.name === undefined ? `${brand.shortName}-存档分享.zip` : selected[0].name.split("/").at(-1)!)}`,
      );
      return c.body(body);
    } catch (e) {
      if (lease) await withLock(async () => (await sharing.releaseDownload(lease)));
      release();
      throw e;
    }
  });
}
