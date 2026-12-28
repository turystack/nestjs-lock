import { randomUUID } from 'node:crypto'

import { Inject, Injectable, Logger } from '@nestjs/common'

import { LOCK_STORE } from '@/lock.constants.js'
import { LockError, LockLostError } from '@/lock.errors.js'
import type { AcquiredLock, LockOptions } from '@/lock.types.js'

import type { LockStore } from '@/store/lock.store.js'

const DEFAULT_TIME_TO_LIVE_MILLISECONDS = 10_000
const DEFAULT_WAIT_TIMEOUT = 5_000
const DEFAULT_RETRY_INTERVAL = 100

/**
 * A time to live in whole milliseconds, rounded up. Anything that is no
 * positive number is refused before it reaches the storage: it would be a lock
 * that never holds, or never lets go.
 */
function wholeMilliseconds(timeToLiveMilliseconds: number): number {
	const isDuration =
		Number.isFinite(timeToLiveMilliseconds) && timeToLiveMilliseconds > 0

	if (!isDuration) {
		throw new RangeError(
			`[LockModule] timeToLiveMilliseconds must be a positive number of milliseconds, got ${timeToLiveMilliseconds}`,
		)
	}

	return Math.ceil(timeToLiveMilliseconds)
}

/**
 * Service for acquiring, renewing and releasing distributed locks on the
 * storage of the module: DynamoDB by default, Redis as an option.
 *
 * @example
 * ```ts
 * import { LockService } from '@turystack/nestjs-lock'
 *
 * @Injectable()
 * class OrdersService {
 *   constructor(private readonly lock: LockService) {}
 *
 *   async process(orderId: string) {
 *     const { unlock } = await this.lock.lock(`order:${orderId}`)
 *     try {
 *       // critical section
 *     } finally {
 *       await unlock()
 *     }
 *   }
 * }
 * ```
 */
@Injectable()
export class LockService {
	private readonly logger = new Logger(LockService.name)

	constructor(
		@Inject(LOCK_STORE)
		private readonly store: LockStore,
	) {}

	/**
	 * Acquires a distributed lock for the given key.
	 *
	 * Tries once, then waits for the lock to be free until it is acquired or the
	 * wait timeout is exceeded; `waitTimeout: 0` is a single attempt.
	 * Returns `unlock`, which **must** be called to release the lock, and
	 * `renew`, for work that may outlast `timeToLiveMilliseconds`.
	 *
	 * Both act only on what this call acquired. Work that outlives its time to
	 * live has lost the lock, and another holder may be running: `renew` throws
	 * {@link LockLostError}, and `unlock` leaves the key alone and logs a
	 * warning, since the two ran together.
	 *
	 * @throws {LockError} If the lock cannot be acquired within the wait timeout.
	 */
	async lock(key: string, options?: LockOptions): Promise<AcquiredLock> {
		const timeToLiveMilliseconds = wholeMilliseconds(
			options?.timeToLiveMilliseconds ?? DEFAULT_TIME_TO_LIVE_MILLISECONDS,
		)
		const waitTimeout = options?.waitTimeout ?? DEFAULT_WAIT_TIMEOUT
		const retryInterval = options?.retryInterval ?? DEFAULT_RETRY_INTERVAL

		const token = randomUUID()
		const deadline = Date.now() + waitTimeout

		while (true) {
			const isAcquired = await this.store.acquire(
				key,
				token,
				timeToLiveMilliseconds,
			)

			if (isAcquired) {
				return {
					renew: (milliseconds = timeToLiveMilliseconds) =>
						this.renew(key, token, milliseconds),
					unlock: () => this.release(key, token),
				}
			}

			await this.waitForRelease(key, deadline, retryInterval)
		}
	}

	/**
	 * Returns when the lock looks free. The wait only reads: a refused write
	 * costs DynamoDB as much as a write that lands, several times a read.
	 */
	private async waitForRelease(
		key: string,
		deadline: number,
		retryInterval: number,
	): Promise<void> {
		let isHeld = true

		while (isHeld) {
			const timeLeft = deadline - Date.now()

			// Written so that a wait that is no number (`NaN`) ends as well.
			if (!(timeLeft > 0)) {
				throw new LockError(key)
			}

			await this.sleep(Math.min(retryInterval, timeLeft))
			isHeld = await this.store.isHeld(key)
		}
	}

	private async renew(
		key: string,
		token: string,
		timeToLiveMilliseconds: number,
	): Promise<void> {
		const isRenewed = await this.store.renew(
			key,
			token,
			wholeMilliseconds(timeToLiveMilliseconds),
		)

		if (!isRenewed) {
			throw new LockLostError(key)
		}
	}

	private async release(key: string, token: string): Promise<void> {
		const isReleased = await this.store.release(key, token)

		if (!isReleased) {
			this.logger.warn({
				key,
				message:
					'The lock was gone before it was released: it expired while the work ran, or was released twice. Raise timeToLiveMilliseconds above the longest run, or renew it as the work goes.',
			})
		}
	}

	private sleep(milliseconds: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, milliseconds))
	}
}
