// @file infrastructure/iam/session/redis/src/adapters/redis-session.adapter.ts

import type { SessionRepository } from "@architecture/iam/application";
import {
  type SessionEntity,
  SessionIdentifierValueObject,
  type UserIdentifierValueObject,
} from "@architecture/iam/domain";
import type { Redis } from "ioredis";

import {
  parseSessionRecord,
  RedisSessionReader,
  sessionKey,
  type SessionRecord,
} from "./redis-session-reader.js";

const SAVE_SESSION_SCRIPT = `
redis.call("ZREMRANGEBYSCORE", KEYS[2], "-inf", ARGV[5])
redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])
redis.call("ZADD", KEYS[2], ARGV[3], ARGV[4])

local maximum = tonumber(ARGV[6])
if maximum > 0 then
  local overflow = redis.call("ZCARD", KEYS[2]) - maximum
  if overflow > 0 then
    local revoked = redis.call("ZRANGE", KEYS[2], 0, overflow - 1)
    for _, sessionId in ipairs(revoked) do
      redis.call("DEL", "session:" .. sessionId)
      redis.call("ZREM", KEYS[2], sessionId)
    end
  end
end

return 1
`;

const UPDATE_ACTIVITY_SCRIPT = `
local current = redis.call("GET", KEYS[1])
if not current then
  return 0
end
if current ~= ARGV[1] then
  return 2
end
if redis.call("SET", KEYS[1], ARGV[2], "XX", "KEEPTTL") then
  return 1
end
return 0
`;

export class RedisSessionAdapter implements SessionRepository {
  private readonly reader: RedisSessionReader;

  constructor(private readonly redis: Redis) {
    this.reader = new RedisSessionReader(redis);
  }

  async save(session: SessionEntity): Promise<void> {
    await this.persistAtomically(session, 0);
  }

  async saveEnforcingMaximum(
    session: SessionEntity,
    maximumActiveSessions: number,
  ): Promise<void> {
    if (!Number.isInteger(maximumActiveSessions) || maximumActiveSessions < 1) {
      throw new RangeError(
        "Maximum active sessions must be a positive integer",
      );
    }

    await this.persistAtomically(session, maximumActiveSessions);
  }

  private async persistAtomically(
    session: SessionEntity,
    maximumActiveSessions: number,
  ): Promise<void> {
    const record: SessionRecord = {
      userId: session.userId.value,
      userSessionVersion: session.userSessionVersion,
      expiresAt: session.expiresAt.toISOString(),
      createdAt: session.createdAt.toISOString(),
      lastActivityAt: session.lastActivityAt.toISOString(),
      ...(session.client ? { client: session.client } : {}),
      ...(session.network ? { network: session.network } : {}),
    };

    const ttl = Math.max(
      1,
      Math.floor((session.expiresAt.getTime() - Date.now()) / 1000),
    );

    await this.redis.eval(
      SAVE_SESSION_SCRIPT,
      2,
      sessionKey(session.identifier),
      this.userSessionsKey(session.userId),
      JSON.stringify(record),
      ttl,
      session.expiresAt.getTime(),
      session.identifier.value,
      Date.now(),
      maximumActiveSessions,
    );
  }

  findById(id: SessionIdentifierValueObject): Promise<SessionEntity | null> {
    return this.reader.findById(id);
  }

  async updateLastActivity(
    id: SessionIdentifierValueObject,
    lastActivityAt: Date,
  ): Promise<void> {
    const key = sessionKey(id);
    for (;;) {
      const data = await this.redis.get(key);
      if (!data) {
        return;
      }

      const parsed = parseSessionRecord(data);
      if (!parsed) {
        return;
      }

      const { record } = parsed;
      if (lastActivityAt.getTime() <= Date.parse(record.lastActivityAt)) {
        return;
      }

      const result = await this.redis.eval(
        UPDATE_ACTIVITY_SCRIPT,
        1,
        key,
        data,
        JSON.stringify({
          ...record,
          lastActivityAt: lastActivityAt.toISOString(),
        }),
      );
      if (result === 0 || result === 1) {
        return;
      }
      if (result !== 2) {
        throw new Error("Unexpected session activity update result");
      }
      // Activity only moves forward, so an equal or newer snapshot ends the retry.
    }
  }

  async delete(id: SessionIdentifierValueObject): Promise<void> {
    const session = await this.findById(id);
    await this.redis.del(sessionKey(id));
    if (session) {
      await this.redis.zrem(this.userSessionsKey(session.userId), id.value);
    }
  }

  async deleteAllForUser(userId: UserIdentifierValueObject): Promise<void> {
    const key = this.userSessionsKey(userId);
    const now = Date.now();
    await this.redis.zremrangebyscore(key, "-inf", now);
    const sessionIds = await this.redis.zrangebyscore(key, now, "+inf");

    if (sessionIds.length > 0) {
      const pipeline = this.redis.multi();
      for (const sessionId of sessionIds) {
        pipeline.del(`session:${sessionId}`);
      }
      pipeline.del(key);
      await pipeline.exec();
    }
  }

  async findActiveForUser(
    userId: UserIdentifierValueObject,
  ): Promise<readonly SessionEntity[]> {
    const key = this.userSessionsKey(userId);
    const now = Date.now();
    await this.redis.zremrangebyscore(key, "-inf", now);
    const sessionIds = await this.redis.zrangebyscore(key, now, "+inf");
    const sessions = await Promise.all(
      sessionIds.map((sessionId) => {
        const id = SessionIdentifierValueObject.create(sessionId);
        return id.success ? this.findById(id.value) : Promise.resolve(null);
      }),
    );

    return sessions.filter(
      (session): session is SessionEntity => session !== null,
    );
  }

  private userSessionsKey(userId: UserIdentifierValueObject): string {
    return `user-sessions:${userId.value}`;
  }
}
