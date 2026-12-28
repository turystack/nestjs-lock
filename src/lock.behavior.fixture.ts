import { randomUUID } from 'node:crypto'

import { Injectable, Logger } from '@nestjs/common'
import { Test, type TestingModule } from '@nestjs/testing'
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'

import { Lock } from '@/lock.decorator.js'
import { LockError, LockLostError } from '@/lock.errors.js'
import { LockModule } from '@/lock.module.js'
import { LockService } from '@/lock.service.js'
import { type TestStorage, wait } from '@/storage.fixture.js'

const CONTENDERS = 50

/** The last unit of a rental: read, think, write — wrong whenever two overlap. */
@Injectable()
class StockService {
	static left = 0
	static running = 0
	static overlapped = false

	@Lock<
		[
			string,
		]
	>(([unitId]) => `rental-unit:${unitId}`, {
		retryInterval: 10,
		waitTimeout: 30_000,
	})
	async reserve(_unitId: string): Promise<boolean> {
		StockService.running += 1
		StockService.overlapped ||= StockService.running > 1
		const { left } = StockService
		await wait(5)
		StockService.running -= 1

		if (left === 0) {
			return false
		}

		StockService.left = left - 1

		return true
	}

	@Lock('failing', {
		waitTimeout: 0,
	})
	async fail(): Promise<void> {
		throw new Error('payment refused')
	}
}

const ONCE = {
	waitTimeout: 0,
}

/**
 * Two processes and one storage: each module below has a service of its own,
 * as two instances of an API do. A mock has no clock and no atomic step, so
 * what the lock is for can only be seen here.
 */
export function describeLockBehavior(storage: TestStorage): void {
	describe(`lock · ${storage.name}, two instances`, () => {
		let one: TestingModule
		let other: TestingModule
		let order: string

		const instance = async (): Promise<TestingModule> => {
			const moduleRef = await Test.createTestingModule({
				imports: [
					LockModule.register(storage.options),
				],
				providers: [
					StockService,
				],
			}).compile()

			return moduleRef.init().then(() => moduleRef)
		}

		beforeAll(async () => {
			await storage.start()
			;[one, other] = await Promise.all([
				instance(),
				instance(),
			])
		}, 30_000)

		afterAll(async () => {
			await Promise.all([
				one?.close(),
				other?.close(),
			])
			await storage.stop()
		})

		beforeEach(() => {
			order = `order:${randomUUID()}`
			StockService.running = 0
			StockService.overlapped = false
		})

		afterEach(() => {
			vi.restoreAllMocks()
		})

		it('gives the lock to one of fifty simultaneous attempts', async () => {
			const attempts = await Promise.allSettled(
				Array.from(
					{
						length: CONTENDERS,
					},
					(_, index) =>
						(index % 2 ? one : other).get(LockService).lock(order, ONCE),
				),
			)
			const refused = attempts.filter(({ status }) => status === 'rejected')

			expect(refused).toHaveLength(CONTENDERS - 1)
			for (const refusal of refused) {
				expect((refusal as PromiseRejectedResult).reason).toBeInstanceOf(
					LockError,
				)
			}
		})

		it('never runs two of fifty waiting reservations together', async () => {
			StockService.left = 1

			const reserved = await Promise.all(
				Array.from(
					{
						length: CONTENDERS,
					},
					(_, index) =>
						(index % 2 ? one : other).get(StockService).reserve(order),
				),
			)

			expect(reserved.filter(Boolean)).toHaveLength(1)
			expect(StockService.overlapped).toBe(false)
		}, 60_000)

		it('leaves the next holder its lock when the first one outlived its own', async () => {
			const warn = vi
				.spyOn(Logger.prototype, 'warn')
				.mockImplementation(() => undefined)
			const first = await one.get(LockService).lock(order, {
				timeToLiveMilliseconds: 1_000,
			})
			await storage.advance(1_100)
			const second = await other.get(LockService).lock(order, ONCE)

			await first.unlock()

			// The second still holds it: nobody else gets in.
			await expect(one.get(LockService).lock(order, ONCE)).rejects.toThrow(
				LockError,
			)
			expect(warn).toHaveBeenCalledWith(
				expect.objectContaining({
					key: order,
				}),
			)

			await second.unlock()
			await expect(
				one.get(LockService).lock(order, ONCE),
			).resolves.toBeDefined()
		})

		it('gives an expired lock to one of fifty, still in the storage or not', async () => {
			await one.get(LockService).lock(order, {
				timeToLiveMilliseconds: 1_000,
			})
			await storage.advance(1_100)

			const attempts = await Promise.allSettled(
				Array.from(
					{
						length: CONTENDERS,
					},
					(_, index) =>
						(index % 2 ? one : other).get(LockService).lock(order, ONCE),
				),
			)

			expect(
				attempts.filter(({ status }) => status === 'fulfilled'),
			).toHaveLength(1)
		})

		it('keeps the lock of who renews it past its first time to live', async () => {
			const { renew, unlock } = await one.get(LockService).lock(order, {
				timeToLiveMilliseconds: 1_000,
			})

			for (let step = 0; step < 3; step += 1) {
				await storage.advance(600)
				await renew()
			}

			await expect(other.get(LockService).lock(order, ONCE)).rejects.toThrow(
				LockError,
			)
			await unlock()
			await expect(
				other.get(LockService).lock(order, ONCE),
			).resolves.toBeDefined()
		})

		it('tells who renews too late that the lock is lost, and touches nobody else', async () => {
			const late = await one.get(LockService).lock(order, {
				timeToLiveMilliseconds: 1_000,
			})
			await storage.advance(1_100)
			await expect(late.renew()).rejects.toThrow(LockLostError)

			const next = await other.get(LockService).lock(order, {
				timeToLiveMilliseconds: 1_000,
				waitTimeout: 0,
			})
			await expect(late.renew(60_000)).rejects.toThrow(LockLostError)
			await storage.advance(1_100)
			await expect(next.renew()).rejects.toThrow(LockLostError)
		})

		it('releases nothing the second time it is called', async () => {
			vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
			const first = await one.get(LockService).lock(order, ONCE)
			await first.unlock()
			await other.get(LockService).lock(order, ONCE)

			await first.unlock()

			await expect(one.get(LockService).lock(order, ONCE)).rejects.toThrow(
				LockError,
			)
		})

		it('takes a key with a `*` as it is written', async () => {
			const wildcard = await one.get(LockService).lock(`${order}:*`, ONCE)
			await other.get(LockService).lock(`${order}:3`, ONCE)

			await wildcard.unlock()

			await expect(
				one.get(LockService).lock(`${order}:3`, ONCE),
			).rejects.toThrow(LockError)
			await expect(
				one.get(LockService).lock(`${order}:*`, ONCE),
			).resolves.toBeDefined()
		})

		it('waits for the holder and takes the lock when it leaves', async () => {
			const first = await one.get(LockService).lock(order)
			const waiting = other.get(LockService).lock(order, {
				retryInterval: 20,
				waitTimeout: 2_000,
			})
			let isAcquired = false
			void waiting.then(() => {
				isAcquired = true
			})
			await wait(100)
			expect(isAcquired).toBe(false)
			await first.unlock()

			await expect(waiting).resolves.toBeDefined()
		})

		it('frees the lock of a process that died, by its time to live', async () => {
			await one.get(LockService).lock(order, {
				timeToLiveMilliseconds: 700,
			})
			const startedAt = Date.now()

			await expect(
				other.get(LockService).lock(order, {
					retryInterval: 50,
					waitTimeout: 3_000,
				}),
			).resolves.toBeDefined()
			// Milliseconds are kept: not freed early, nor held to a whole second.
			expect(Date.now() - startedAt).toBeGreaterThan(500)
			expect(Date.now() - startedAt).toBeLessThan(950)
		})

		it('frees the lock of a method that failed, and answers its error', async () => {
			for (const moduleRef of [
				one,
				other,
			]) {
				await expect(moduleRef.get(StockService).fail()).rejects.toThrow(
					'payment refused',
				)
			}
		})
	})
}
