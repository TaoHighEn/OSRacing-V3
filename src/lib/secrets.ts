import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

// ---- 密碼 -------------------------------------------------------------------

/** scrypt$<salt>$<hash>（base64url） */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 32);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await scryptAsync(password, Buffer.from(salt, "base64url"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ---- LINE 金鑰加密 ------------------------------------------------------------

/**
 * 加密金鑰由環境變數 SECRETS_KEY 衍生，未設定時用 CRON_SECRET。
 * 更換這個值會讓已存的 LINE 金鑰無法解密，需要到「LINE 設定」重新輸入。
 */
function key(): Buffer {
  const material = process.env.SECRETS_KEY || process.env.CRON_SECRET || (process.env.LINE_DRY_RUN === "1" ? "local-dev-only" : "");
  if (!material) throw new Error("伺服器缺少 SECRETS_KEY（或 CRON_SECRET），無法存取 LINE 金鑰");
  return createHash("sha256").update(`line-credentials:${material}`).digest();
}

/** v1.<iv>.<tag>.<ciphertext>（base64url） */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), data].map((p) => (typeof p === "string" ? p : p.toString("base64url"))).join(".");
}

/** 解密失敗（金鑰被換掉或資料損毀）回傳 null。 */
export function decryptSecret(stored: string | null): string | null {
  if (!stored) return null;
  const [version, iv, tag, data] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** 給 LINE 推播連結用的簽章（與加密金鑰同一份材料、不同用途）。 */
export function signLink(payload: string): string {
  return createHmac("sha256", key()).update(`link:${payload}`).digest("base64url");
}

export function verifyLink(payload: string, signature: string): boolean {
  const a = Buffer.from(signature);
  const b = Buffer.from(signLink(payload));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 畫面上只顯示末四碼。 */
export function maskSecret(value: string | null): string {
  if (!value) return "（未設定）";
  return `••••••${value.slice(-4)}`;
}
