// 與 src/lib/secrets.ts 的 hashPassword 相同格式（scrypt$salt$hash），給本機範例資料用。
import { randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await promisify(scrypt)(password, salt, 32);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}
