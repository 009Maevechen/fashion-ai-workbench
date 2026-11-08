import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  decryptProviderSecret,
  encryptProviderSecret,
  migrateProviderSecret,
} from "../src/lib/ai/provider-key-crypto";

test("旧网页密钥可以读取并迁移到当前桌面主密钥", () => {
  const desktopKey = crypto.randomBytes(32);
  const legacyWebKey = crypto.randomBytes(32);
  const legacyCiphertext = encryptProviderSecret("provider-secret", legacyWebKey);

  const recovered = decryptProviderSecret(legacyCiphertext, [
    { key: desktopKey, source: "primary" },
    { key: legacyWebKey, source: "legacy" },
  ]);
  assert.equal(recovered.secret, "provider-secret");
  assert.equal(recovered.source, "legacy");

  const migration = migrateProviderSecret(legacyCiphertext, [
    { key: desktopKey, source: "primary" },
    { key: legacyWebKey, source: "legacy" },
  ]);
  assert.equal(migration.migrated, true);
  const migrated = decryptProviderSecret(migration.payload, [
    { key: desktopKey, source: "primary" },
  ]);
  assert.equal(migrated.secret, "provider-secret");
  assert.equal(migrated.source, "primary");
});

test("未知主密钥不能把密文误判为可用配置", () => {
  const ciphertext = encryptProviderSecret(
    "provider-secret",
    crypto.randomBytes(32),
  );
  assert.throws(
    () =>
      decryptProviderSecret(ciphertext, [
        { key: crypto.randomBytes(32), source: "primary" },
      ]),
    /API Key 无法解密/,
  );
});
