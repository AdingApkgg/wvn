import { cp, mkdir, readFile } from "node:fs/promises";
const dir = "node_modules/@web-visual-novel/player/";
const sdk = JSON.parse(await readFile(dir + "package.json", "utf8"));
const metadata = JSON.parse(await readFile("package.json", "utf8"));
if (metadata.dependencies[sdk.name] !== sdk.version)
  throw Error("SDK_VERSION_MISMATCH");
await mkdir("dist/player", { recursive: true });
for (const file of ["runtime", "shell", "LICENSE", "NOTICE.md"])
  await cp(dir + file, "dist/player/" + file, { recursive: true });
