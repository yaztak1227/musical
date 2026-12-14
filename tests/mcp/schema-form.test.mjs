import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import {
  canRenderSchema,
  initialValue,
  parseArguments,
  readPath,
  updatePath,
} from "../../src/components/mcpSchema.ts";

const catalog = JSON.parse(readFileSync(new URL("../../src-tauri/mcp-tools.json", import.meta.url), "utf8"));

test("the schema-driven form covers every published MCP tool", () => {
  assert.equal(catalog.length, 51);
  assert.deepEqual(catalog.filter((tool) => !canRenderSchema(tool.inputSchema)).map((tool) => tool.name), []);
  const validator = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
  assert.doesNotThrow(() => catalog.forEach((tool) => validator.compile(tool.inputSchema)));
});

test("schema edits preserve nested values, arrays, and explicit null", () => {
  const nested = { type: "object", properties: { items: { type: "array", items: { type: "string" } } } };
  assert.equal(canRenderSchema(nested), true);
  let args = updatePath({}, ["items"], []);
  args = updatePath(args, ["items", 0], "first");
  args = updatePath(args, ["items", 1], "second");
  assert.deepEqual(readPath(args, ["items"]), ["first", "second"]);
  args = updatePath(args, ["items", 0]);
  assert.deepEqual(readPath(args, ["items"]), ["second"]);
  args = updatePath(args, ["rating"], null);
  assert.equal(readPath(args, ["rating"]), null);
  assert.equal(parseArguments(JSON.stringify(args))?.rating, null);
});

test("unsupported unions retain JSON editing and numeric defaults respect bounds", () => {
  assert.equal(canRenderSchema({ anyOf: [{ type: "string" }, { type: "number" }] }), false);
  assert.equal(canRenderSchema({ anyOf: [{ type: "integer" }, { type: "null" }] }), true);
  assert.equal(initialValue({ type: "integer", minimum: 1, maximum: 5 }), 1);
  assert.equal(parseArguments("[]"), null);
  assert.equal(parseArguments("{unfinished"), null);
});
