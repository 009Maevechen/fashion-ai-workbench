import crypto from "node:crypto";

export type ProviderEncryptionKey = {
  key: Buffer;
  source: "primary" | "legacy";
};

export function encryptProviderSecret(secret: string, key: Buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    body.toString("base64"),
  ].join(".");
}

export function decryptProviderSecret(
  payload: string,
  candidates: ProviderEncryptionKey[],
) {
  const [version, iv, tag, body] = payload.split(".");
  if (version !== "v1" || !iv || !tag || !body)
    throw new Error("API Key 无法解密，请重新编辑该提供商并填写密钥");

  for (const candidate of candidates) {
    if (candidate.key.length !== 32) continue;
    try {
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        candidate.key,
        Buffer.from(iv, "base64"),
      );
      decipher.setAuthTag(Buffer.from(tag, "base64"));
      return {
        secret: Buffer.concat([
          decipher.update(Buffer.from(body, "base64")),
          decipher.final(),
        ]).toString("utf8"),
        source: candidate.source,
      };
    } catch {
      // Try the next known key. Desktop and web development builds used
      // different key sources before the storage format was unified.
    }
  }

  throw new Error("API Key 无法解密，请重新编辑该提供商并填写密钥");
}

export function migrateProviderSecret(
  payload: string,
  candidates: ProviderEncryptionKey[],
) {
  const recovered = decryptProviderSecret(payload, candidates);
  return recovered.source === "primary"
    ? { payload, migrated: false }
    : {
        payload: encryptProviderSecret(recovered.secret, candidates[0].key),
        migrated: true,
      };
}
