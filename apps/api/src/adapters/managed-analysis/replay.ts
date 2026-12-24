import { createHmac } from "node:crypto";

import type { Redis } from "ioredis";
// Redis reads the lease/replay clock itself. A new process, lost marker or eviction starts a full quarantine.
const CLAIM = `
local now=redis.call('TIME'); local ms=tonumber(now[1])*1000+math.floor(tonumber(now[2])/1000)
local run=string.match(redis.call('INFO','server'),'run_id:([0-9a-f]+)')
local evictions=string.match(redis.call('INFO','stats'),'evicted_keys:(%d+)')
if not run or not evictions then return -1 end
local epoch=run..':'..evictions
if redis.call('HGET',KEYS[1],'epoch')~=epoch then
 redis.call('HSET',KEYS[1],'epoch',epoch,'until',ms+60000); return -1
end
if ms<tonumber(redis.call('HGET',KEYS[1],'until') or ms+60000) then return -1 end
if redis.call('EXISTS',KEYS[2])==1 then return 0 end
redis.call('SET',KEYS[2],'1','PX',60000)
redis.call('ZREMRANGEBYSCORE',KEYS[4],'-inf',ms)
if redis.call('EXISTS',KEYS[3])==1 or redis.call('ZCARD',KEYS[4])>=2 then return 2 end
redis.call('SET',KEYS[3],ARGV[1],'PX',7000)
redis.call('ZADD',KEYS[4],ms+7000,ARGV[1]);redis.call('PEXPIRE',KEYS[4],7000);return 1
`;
const RELEASE = `if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('DEL',KEYS[1]) end;redis.call('ZREM',KEYS[2],ARGV[1]);return 1`;
export class Replay {
  constructor(
    private readonly redis: Redis,
    private readonly secret: string,
    private readonly installation: string,
  ) {}
  private keys(attempt: string, session: string) {
    const prefix = "managed-intent:v1:" + this.installation + ":";
    const alias = createHmac("sha256", this.secret)
      .update("managed-intent:lease:" + this.installation + ":" + session)
      .digest("base64url");
    return [
      prefix + "continuity",
      prefix + "attempt:" + attempt,
      prefix + "lease:" + alias,
      prefix + "active",
    ] as const;
  }
  async claim(
    attempt: string,
    session: string,
    signal: AbortSignal,
  ): Promise<"ok" | "unavailable" | "duplicate" | "capacity"> {
    if (this.redis.status !== "ready" || signal.aborted) {
      return "unavailable";
    }
    const code = await this.redis.eval(
      CLAIM,
      4,
      ...this.keys(attempt, session),
      attempt,
    );
    if (signal.aborted) {
      return "unavailable";
    }
    if (code === 1) {
      return "ok";
    }
    if (code === 0) {
      return "duplicate";
    }
    if (code === 2) {
      return "capacity";
    }
    return "unavailable";
  }
  async release(attempt: string, session: string) {
    const k = this.keys(attempt, session);
    if (this.redis.status === "ready") {
      await this.redis.eval(RELEASE, 2, k[2], k[3], attempt);
    }
  }
  /** Prime continuity without reserving any attempts, so an operator can warm the 60s window without sending a brief. */
  async prime() {
    const keys = this.keys("unused", "unused");
    const prime =
      CLAIM.slice(0, CLAIM.indexOf("if redis.call('EXISTS',KEYS[2])")) +
      "return 1";
    await this.redis.eval(prime, 1, keys[0]);
  }
}
