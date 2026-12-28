import { Inject } from '@nestjs/common'

import { LockService } from '@/lock.service.js'
import type { LockKeyResolver, LockOptions } from '@/lock.types.js'

/**
 * Method decorator that acquires a distributed lock before execution
 * and releases it after (even on error).
 *
 * Auto-injects {@link LockService} into the class instance. The method has no
 * handle to renew the lock: when it can outlast the time to live, call
 * {@link LockService.lock} and `renew` between its steps.
 *
 * The key is a static string, or a resolver that receives the method
 * arguments as a tuple. The tuple generic is optional — pass it when you want
 * the arguments typed.
 *
 * @param key - Static key or resolver function receiving the method arguments.
 * @param options - Optional lock configuration (time to live, wait timeout, retry interval).
 *
 * @example
 * ```ts
 * import { Lock } from '@turystack/nestjs-lock'
 *
 * class OrdersService {
 *   @Lock(([orderId]) => `order:${orderId}`, { timeToLiveMilliseconds: 15_000 })
 *   async process(orderId: string) {
 *     // automatically locked/unlocked
 *   }
 *
 *   // Optionally type the arguments tuple:
 *   @Lock<[string]>(([orderId]) => `order:${orderId}`)
 *   async cancel(orderId: string) {}
 * }
 * ```
 */
export function Lock<T extends unknown[] = unknown[]>(
	key: LockKeyResolver<T>,
	options?: LockOptions,
): MethodDecorator {
	return (
		target: object,
		_propertyKey: string | symbol,
		descriptor: PropertyDescriptor,
	) => {
		Inject(LockService)(target, 'lockService')
		const original = descriptor.value

		descriptor.value = async function (
			this: Record<string, unknown>,
			...methodArguments: unknown[]
		) {
			const lockService = this.lockService as LockService
			const resolvedKey =
				typeof key === 'string' ? key : await key(methodArguments as T)
			const { unlock } = await lockService.lock(resolvedKey, options)
			try {
				return await original.apply(this, methodArguments)
			} finally {
				await unlock()
			}
		}

		return descriptor
	}
}
