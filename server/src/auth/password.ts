import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

// argon2id with OWASP's minimum settings: 19 MiB, 2 passes, 1 thread. Kept in
// each hash, so they can be raised later without breaking old passwords.
const memoryKiB = 19 * 1024;
const passes = 2;
const threads = 1;
const keyBytes = 32;
const saltBytes = 16;

interface Cost {
  memory: number;
  passes: number;
  parallelism: number;
  tagLength: number;
}

// Node runs these on its thread pool, 4 at a time. Each holds 19 MiB while it
// runs, so a burst of logins waits instead of using up the phone's memory.
function derive(password: string, salt: Buffer, cost: Cost): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2("argon2id", { message: password, nonce: salt, ...cost }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

/** Returns the password's hash in the usual $argon2id$v=19$m=...,t=...,p=...$salt$key form. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(saltBytes);
  const key = await derive(password, salt, { memory: memoryKiB, passes, parallelism: threads, tagLength: keyBytes });
  return `$argon2id$v=19$m=${memoryKiB},t=${passes},p=${threads}$${unpadded(salt)}$${unpadded(key)}`;
}

const hashPattern = /^\$argon2id\$v=19\$m=(\d+),t=([1-9]\d*),p=([1-9]\d*)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/**
 * Says whether password matches a hash from hashPassword. The final comparison
 * takes the same time however many bytes match.
 */
export async function checkPassword(hash: string, password: string): Promise<boolean> {
  const parts = hashPattern.exec(hash);
  if (!parts) return false;
  const [memory, passes, parallelism] = parts.slice(1, 4).map(Number);
  const key = Buffer.from(parts[5], "base64");
  const got = await derive(password, Buffer.from(parts[4], "base64"), { memory, passes, parallelism, tagLength: key.length });
  return timingSafeEqual(got, key);
}

function unpadded(bytes: Buffer): string {
  return bytes.toString("base64").replace(/=+$/, "");
}
