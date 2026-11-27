import assert from "node:assert/strict";
import { writeFileSync, unlinkSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseComposeEnvValue, loadComposeDotEnv } from "./compose-dotenv.mjs";

assert.equal(parseComposeEnvValue('"abc#def"'), "abc#def");
assert.equal(parseComposeEnvValue("'abc def'"), "abc def");
assert.equal(parseComposeEnvValue("plain"), "plain");
// Legitimate password that starts/ends with quote must not be corrupted when
// already resolved in process.env — parseComposeEnvValue is FILE-only.
assert.equal(parseComposeEnvValue('""keep""'), '"keep"');

const dir = mkdtempSync(path.join(tmpdir(), "compose-dotenv-"));
const file = path.join(dir, ".env");
writeFileSync(
  file,
  [
    'GRIZZLY_OWNER_PASSWORD="Owner#Secret99"',
    "GRIZZLY_OWNER_USER=owner",
    "SAFE_FLAG=1",
    "",
  ].join("\n"),
  "utf8",
);

delete process.env.GRIZZLY_OWNER_PASSWORD;
delete process.env.GRIZZLY_OWNER_USER;
delete process.env.SAFE_FLAG;
const { loaded } = loadComposeDotEnv(file);
assert.ok(loaded >= 3);
assert.equal(process.env.GRIZZLY_OWNER_PASSWORD, "Owner#Secret99");
assert.equal(process.env.GRIZZLY_OWNER_USER, "owner");
assert.equal(process.env.SAFE_FLAG, "1");

// Do not override Compose-injected values
process.env.GRIZZLY_OWNER_PASSWORD = "AlreadyFromCompose";
loadComposeDotEnv(file, { override: false });
assert.equal(process.env.GRIZZLY_OWNER_PASSWORD, "AlreadyFromCompose");

unlinkSync(file);
console.log("compose-dotenv.test.mjs OK");
