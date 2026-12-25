import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { redisConfig, sandboxConfig } from '@yt-agent/config';
import { Redis } from 'ioredis';

// 成员是用户，分数是租约截止时间。用 Redis 时钟原子检查所有 Worker 的总量及每人一个名额。
const reserve = `
  local t = redis.call('TIME')
  local now = t[1] * 1000 + math.floor(t[2] / 1000)
  redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
  if redis.call('ZSCORE', KEYS[1], ARGV[1]) or redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then
    return 0
  end
  local expires = now + tonumber(ARGV[3])
  redis.call('ZADD', KEYS[1], expires, ARGV[1])
  local latest = redis.call('ZREVRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  redis.call('PEXPIREAT', KEYS[1], latest[2])
  return expires
`;

const release = `
  if redis.call('ZSCORE', KEYS[1], ARGV[1]) == ARGV[2] then
    redis.call('ZREM', KEYS[1], ARGV[1])
  end
`;

@Injectable()
export class SandboxCapacity implements OnModuleDestroy {
  private readonly config = sandboxConfig();
  private readonly redis =
    this.config &&
    new Redis({
      ...redisConfig(),
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      autoResendUnfulfilledCommands: false,
      commandTimeout: 3000,
    }).on('error', () => Logger.warn('沙箱并发控制连接异常', SandboxCapacity.name));

  forUser({ tenant_id, principal_id }: { tenant_id: string; principal_id: string }) {
    const { config, redis } = this;
    if (!config || !redis) return undefined;
    const key = 'yt-agent:sandbox:leases';
    const owner = JSON.stringify([tenant_id, principal_id]);

    return {
      config,
      async acquire(ttl_ms: number) {
        const expires = await redis.eval(reserve, 1, key, owner, config.concurrency, ttl_ms);
        if (!expires) return undefined;
        return async () => {
          await redis.eval(release, 1, key, owner, String(expires));
        };
      },
    };
  }

  onModuleDestroy() {
    this.redis?.disconnect();
  }
}
