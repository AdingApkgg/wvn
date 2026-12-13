import assert from "node:assert/strict";
import { test } from "node:test";
import { actions } from "../contract.mjs";
import { spec } from "../openapi.mjs";

test("所有工具和两种身份都导出 HTTP 文档，路径、权限和幂等键一致", () => {
  const doc = spec();
  assert.equal(Object.keys(doc.paths).length, 15);
  for (const op of actions) {
    const entry =
      doc.paths[op.path.replace(":id", "{id}")][op.method.toLowerCase()];
    assert.equal(entry.operationId, op.tool);
    assert.deepEqual(entry.security, [{ [`${op.role}Bearer`]: [] }]);
    assert.equal(entry["x-required-scope"], op.scope);
    assert.equal(
      entry.parameters.some((p) => p.name === "Idempotency-Key" && p.required),
      op.mutates,
    );
    if (op.method === "POST") {
      const { schema } = entry.requestBody.content["application/json"];
      assert.equal(schema.additionalProperties, false);
      assert(
        !("id" in schema.properties || "idempotencyKey" in schema.properties),
      );
    }
  }
});
