import { LOCK_REDIS_PREFIX } from '@/lock.constants.js'

import type { LockStore } from '@/store/lock.store.js'

/**
 * Takes the key when it is free. A key that already holds this token is this
 * very lock: the client sends a command again when its answer got lost.
 */
const ACQUIRE = `
	if redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2], 'NX') then
		return 1
	end
	return redis.call('GET', KEYS[1]) == ARGV[1] and 1 or 0
`

/** Renews the expiry only while the key holds the token, in one step. */
const RENEW = `
	if redis.call('GET', KEYS[1]) == ARGV[1] then
		return redis.call('PEXPIRE', KEYS[1], ARGV[2])
	end
	return 0
`

/** Deletes the key only while it holds the token, in one step. */
const RELEASE = `
	if redis.call('GET', KEYS[1]) == ARGV[1] then
		return redis.call('DEL', KEYS[1])
	end
	return 0
`

/** The part of an `ioredis` client the store uses. */
export type LockRedisClient = {
	eval(
		script: string,
		numberOfKeys: number,
		...keysAndArguments: string[]
	): Promise<unknown>
	exists(key: string): Promise<number>
}

/**
 * {@link LockStore} on one Redis or Valkey server: one key per lock, under
 * `lock:`, that the server itself expires.
 */
export class RedisLockStore implements LockStore {
	constructor(private readonly client: LockRedisClient) {}

	acquire(
		key: string,
		token: string,
		timeToLiveMilliseconds: number,
	): Promise<boolean> {
		return this.run(ACQUIRE, key, token, String(timeToLiveMilliseconds))
	}

	async isHeld(key: string): Promise<boolean> {
		return (await this.client.exists(this.keyOf(key))) > 0
	}

	renew(
		key: string,
		token: string,
		timeToLiveMilliseconds: number,
	): Promise<boolean> {
		return this.run(RENEW, key, token, String(timeToLiveMilliseconds))
	}

	release(key: string, token: string): Promise<boolean> {
		return this.run(RELEASE, key, token)
	}

	private keyOf(key: string): string {
		return `${LOCK_REDIS_PREFIX}${key}`
	}

	private async run(
		script: string,
		key: string,
		...scriptArguments: string[]
	): Promise<boolean> {
		const answer = await this.client.eval(
			script,
			1,
			this.keyOf(key),
			...scriptArguments,
		)

		return Number(answer) > 0
	}
}
