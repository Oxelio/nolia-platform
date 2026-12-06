import type { SessionRepository } from "@architecture/iam/application";
import {
  SessionEntity,
  type SessionIdentifierValueObject,
  UserIdentifierValueObject,
} from "@architecture/iam/domain";
import type { Redis } from "ioredis";

export interface SessionRecord {
  userId: string;
  userSessionVersion: number;
  expiresAt: string;
  createdAt: string;
  lastActivityAt: string;
  client?: SessionEntity["client"];
  network?: SessionEntity["network"];
}

export function sessionKey(id: SessionIdentifierValueObject): string {
  return `session:${id.value}`;
}

export function parseSessionRecord(
  data: string,
): { record: SessionRecord; userId: UserIdentifierValueObject } | null {
  try {
    const record = JSON.parse(data) as Partial<SessionRecord>;
    if (
      typeof record.userId !== "string" ||
      typeof record.userSessionVersion !== "number" ||
      !Number.isSafeInteger(record.userSessionVersion) ||
      record.userSessionVersion < 1 ||
      typeof record.expiresAt !== "string" ||
      typeof record.createdAt !== "string" ||
      typeof record.lastActivityAt !== "string" ||
      Number.isNaN(Date.parse(record.expiresAt)) ||
      Number.isNaN(Date.parse(record.createdAt)) ||
      Number.isNaN(Date.parse(record.lastActivityAt))
    ) {
      return null;
    }

    const userId = UserIdentifierValueObject.create(record.userId);
    return userId.success
      ? { record: record as SessionRecord, userId: userId.value }
      : null;
  } catch {
    return null;
  }
}

export class RedisSessionReader implements Pick<SessionRepository, "findById"> {
  constructor(private readonly redis: Pick<Redis, "get">) {}

  async findById(
    id: SessionIdentifierValueObject,
  ): Promise<SessionEntity | null> {
    const data = await this.redis.get(sessionKey(id));
    const parsed = data ? parseSessionRecord(data) : null;
    if (!parsed) {
      return null;
    }
    const { record, userId } = parsed;
    return SessionEntity.rehydrate({
      identifier: id,
      userId,
      userSessionVersion: record.userSessionVersion,
      expiresAt: new Date(record.expiresAt),
      createdAt: new Date(record.createdAt),
      lastActivityAt: new Date(record.lastActivityAt),
      ...(record.client ? { client: record.client } : {}),
      ...(record.network ? { network: record.network } : {}),
    });
  }
}
