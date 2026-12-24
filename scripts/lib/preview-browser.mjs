import { X509Certificate, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as tls from "node:tls";

// Test-process trust only: no certificate/key replacement or OS trust-store changes.
// Chromium's per-context ignoreHTTPSErrors can loop on parallel self-signed TLS
// handshakes. Trust this exact public key before the handshake instead.
export function previewChromiumOptions(certificatePath) {
  const pem = readFileSync(certificatePath, "utf8");
  const certificate = new X509Certificate(pem);
  if (
    !certificate.checkHost("localhost") ||
    Date.now() < Date.parse(certificate.validFrom) ||
    Date.now() >= Date.parse(certificate.validTo)
  )
    throw new Error("A current localhost preview certificate is required");
  const spki = createHash("sha256")
    .update(certificate.publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
  // Bun 启动前由测试任务提供 NODE_EXTRA_CA_CERTS。兼容 Node 客户端的进程内 CA 列表。
  if (!process.versions.bun) tls.setDefaultCACertificates([...tls.getCACertificates("default"), pem]);
  return {
    executablePath: "/usr/bin/chromium",
    chromiumSandbox: true,
    args: [
      "--disable-dev-shm-usage",
      `--ignore-certificate-errors-spki-list=${spki}`,
    ],
  };
}
