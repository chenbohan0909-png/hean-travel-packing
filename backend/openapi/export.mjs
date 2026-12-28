import SwaggerParser from "@apidevtools/swagger-parser";
import { enrich } from "./responses.mjs";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { buildApp } from "../dist/app.js";
const pool = new Pool();
const app = await buildApp(pool, randomUUID());
await app.ready();
const doc = app.swagger();
enrich(doc);
function normalize(value) {
  if (!value || typeof value !== "object") return;
  if (typeof value.exclusiveMinimum === "number") {
    value.minimum = value.exclusiveMinimum;
    value.exclusiveMinimum = true;
  }
  Object.values(value).forEach(normalize);
}
normalize(doc);
await SwaggerParser.validate(structuredClone(doc));
writeFileSync("openapi/manual.json", JSON.stringify(doc, null, 2) + "\n");
await app.close();
await pool.end();
