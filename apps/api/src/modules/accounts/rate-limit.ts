import { createHmac, randomBytes } from "node:crypto";

const windowMs = 15 * 60 * 1000;
const maxKeys = 10000;

// Один экземпляр на процесс API. Возвращаем время до следующей попытки в секундах.
export function createLimits(now = Date.now) {
  const key = randomBytes(32);
  const buckets = new Map<string, number[]>();
  let cleanupAt = 0;
  function reserve(scope: string, value: string, limit: number) {
    const time = now();
    const cutoff = time - windowMs;
    if (time >= cleanupAt) {
      for (const [id, times] of buckets)
        if (times[times.length - 1]! <= cutoff) buckets.delete(id);
      cleanupAt = time + 60000;
    }
    const id = createHmac("sha256", key)
      .update(scope + ":" + value)
      .digest("hex");
    const times = buckets.get(id) ?? [];
    while (times.length && times[0]! <= cutoff) times.shift();
    if (times.length >= limit) return Math.ceil((times[0]! - cutoff) / 1000);
    if (!times.length && !buckets.has(id) && buckets.size >= maxKeys) return 60;
    times.push(time);
    buckets.set(id, times);
    return 0;
  }
  return {
    register: (ip: string) => reserve("register", ip, 10),
    login: (ip: string, canonicalEmail: string) =>
      reserve("login", ip, 30) || reserve("email", canonicalEmail, 10),
  };
}
