import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

const params = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
const prefix = `$argon2id$v=19$m=${params.memory},t=${params.passes},p=${params.parallelism}$`;
function encode(bytes: Buffer) {
  return bytes.toString("base64").replace(/=+$/, "");
}

function derive(message: string, nonce: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    argon2("argon2id", { ...params, message, nonce }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return prefix + encode(salt) + "$" + encode(hash);
}

export async function verifyPassword(
  password: string,
  encoded: string | undefined,
) {
  // Неизвестный логин также требует одного вычисления Argon2id.
  const parts = encoded?.startsWith(prefix)
    ? encoded.slice(prefix.length).split("$")
    : [];
  const [saltText = "", hashText = ""] = parts;
  const salt = Buffer.from(saltText, "base64");
  const expected = Buffer.from(hashText, "base64");
  if (
    parts.length !== 2 ||
    salt.length !== 16 ||
    expected.length !== params.tagLength ||
    encode(salt) !== saltText ||
    encode(expected) !== hashText
  ) {
    await derive(password, randomBytes(16));
    return false;
  }
  const actual = await derive(password, salt);
  return timingSafeEqual(actual, expected);
}
