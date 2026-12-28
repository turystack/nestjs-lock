import { Logger } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AppError, ConflictError } from '@turystack/exceptions'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LOCK_STORE } from '@/lock.constants.js'
import { LockError, LockLostError } from '@/lock.errors.js'
import { LockService } from '@/lock.service.js'

import type { LockStore } from '@/store/lock.store.js'

describe('LockService', () => {
	let service: LockService
	let store: LockStore

	beforeEach(async () => {
		const moduleRef = await Test.createTestingModule({
			providers: [
				LockService,
				{
					provide: LOCK_STORE,
					useValue: {
						acquire: vi.fn(),
						isHeld: vi.fn(),
						release: vi.fn(),
						renew: vi.fn(),
					},
				},
			],
		}).compile()

		service = moduleRef.get<LockService>(LockService)
		store = moduleRef.get<LockStore>(LOCK_STORE)
	})

	describe('lock', () => {
		it('should acquire lock on first attempt', async () => {
			vi.mocked(store.acquire).mockResolvedValue(true)
			vi.mocked(store.release).mockResolvedValue(true)

			const { unlock } = await service.lock('my-resource')

			expect(store.acquire).toHaveBeenCalledWith(
				'my-resource',
				expect.any(String),
				10_000,
			)

			await unlock()
			expect(store.release).toHaveBeenCalledWith(
				'my-resource',
				vi.mocked(store.acquire).mock.calls[0]?.[1],
			)
		})

		it('should use custom timeToLiveMilliseconds', async () => {
			vi.mocked(store.acquire).mockResolvedValue(true)

			await service.lock('my-resource', {
				timeToLiveMilliseconds: 30_000,
			})

			expect(store.acquire).toHaveBeenCalledWith(
				'my-resource',
				expect.any(String),
				30_000,
			)
		})

		it('should retry and acquire lock on subsequent attempt', async () => {
			vi.mocked(store.acquire)
				.mockResolvedValueOnce(false)
				.mockResolvedValueOnce(true)

			const { unlock } = await service.lock('my-resource', {
				retryInterval: 10,
			})

			expect(store.acquire).toHaveBeenCalledTimes(2)
			await unlock()
		})

		it('should throw LockError when wait timeout is exceeded', async () => {
			vi.mocked(store.acquire).mockResolvedValue(false)

			await expect(
				service.lock('my-resource', {
					retryInterval: 10,
					waitTimeout: 50,
				}),
			).rejects.toThrow(LockError)
		})

		it('tries once, without waiting, under waitTimeout: 0', async () => {
			vi.mocked(store.acquire)
				.mockResolvedValueOnce(true)
				.mockResolvedValueOnce(false)

			await expect(
				service.lock('free', {
					waitTimeout: 0,
				}),
			).resolves.toBeDefined()
			await expect(
				service.lock('taken', {
					waitTimeout: 0,
				}),
			).rejects.toThrow(LockError)
			expect(store.acquire).toHaveBeenCalledTimes(2)
		})

		it('gives up at the wait timeout, not one retry interval later', async () => {
			vi.mocked(store.acquire).mockResolvedValue(false)
			vi.mocked(store.isHeld).mockResolvedValue(true)
			const startedAt = Date.now()

			await expect(
				service.lock('taken', {
					retryInterval: 5_000,
					waitTimeout: 50,
				}),
			).rejects.toThrow(LockError)
			expect(Date.now() - startedAt).toBeLessThan(1_000)
			// Looked at once more at the deadline: the wait is used in full.
			expect(store.isHeld).toHaveBeenCalledWith('taken')
			expect(store.acquire).toHaveBeenCalledTimes(1)
		})

		it('gives up under a wait timeout that is no number', async () => {
			vi.mocked(store.acquire).mockResolvedValue(false)

			await expect(
				service.lock('taken', {
					waitTimeout: Number.NaN,
				}),
			).rejects.toThrow(LockError)
		})

		it('writes again only when the lock looks free', async () => {
			vi.mocked(store.acquire)
				.mockResolvedValueOnce(false)
				.mockResolvedValueOnce(true)
			vi.mocked(store.isHeld)
				.mockResolvedValueOnce(true)
				.mockResolvedValueOnce(true)
				.mockResolvedValueOnce(false)

			await service.lock('busy', {
				retryInterval: 5,
			})

			expect(store.isHeld).toHaveBeenCalledTimes(3)
			expect(store.acquire).toHaveBeenCalledTimes(2)
		})

		it('renews with the token and the time it was taken with, or a new one', async () => {
			vi.mocked(store.acquire).mockResolvedValue(true)
			vi.mocked(store.renew).mockResolvedValue(true)

			const { renew } = await service.lock('report', {
				timeToLiveMilliseconds: 1_500,
			})
			await renew()
			await renew(60_000)

			const token = vi.mocked(store.acquire).mock.calls[0]?.[1]
			expect(vi.mocked(store.renew).mock.calls).toEqual([
				[
					'report',
					token,
					1_500,
				],
				[
					'report',
					token,
					60_000,
				],
			])
		})

		it('throws lock.lost, a 409, when there is nothing of its own to renew', async () => {
			vi.mocked(store.acquire).mockResolvedValue(true)
			vi.mocked(store.renew).mockResolvedValue(false)

			const { renew } = await service.lock('order:123')
			const error = await renew().catch((caught: unknown) => caught)

			expect(error).toBeInstanceOf(LockLostError)
			expect(error).toBeInstanceOf(ConflictError)
			expect(error).toMatchObject({
				code: 'lock.lost',
				key: 'order:123',
				statusCode: 409,
			})
			expect((error as LockLostError).metadata).toBeUndefined()
		})

		it('refuses a time to live that is no positive number, before the storage', async () => {
			for (const timeToLiveMilliseconds of [
				0,
				-1,
				Number.NaN,
				Number.POSITIVE_INFINITY,
			]) {
				await expect(
					service.lock('my-resource', {
						timeToLiveMilliseconds,
					}),
				).rejects.toThrow('must be a positive number of milliseconds')
			}

			expect(store.acquire).not.toHaveBeenCalled()
		})

		it('warns, naming the key, when the lock was already gone', async () => {
			const warn = vi
				.spyOn(Logger.prototype, 'warn')
				.mockImplementation(() => undefined)
			vi.mocked(store.acquire).mockResolvedValue(true)
			vi.mocked(store.release).mockResolvedValue(false)

			const { unlock } = await service.lock('order:1')
			await unlock()

			expect(warn).toHaveBeenCalledWith(
				expect.objectContaining({
					key: 'order:1',
				}),
			)
			warn.mockRestore()
		})

		it('throws lock.not_acquired as a 409 with a human message, the key off the body', async () => {
			vi.mocked(store.acquire).mockResolvedValue(false)

			const error = await service
				.lock('order:123', {
					retryInterval: 10,
					waitTimeout: 50,
				})
				.catch((caught: unknown) => caught)

			expect(error).toBeInstanceOf(LockError)
			expect(error).toBeInstanceOf(ConflictError)
			expect(error).toBeInstanceOf(AppError)
			expect(error).toMatchObject({
				code: 'lock.not_acquired',
				key: 'order:123',
				message: 'The resource is busy. Try again in a moment.',
				name: 'LockError',
				statusCode: 409,
			})
			expect((error as LockError).metadata).toBeUndefined()
			expect(LockError.code).toBe('lock.not_acquired')
		})

		/**
		 * Every own field of an `AppError` reaches the log line of
		 * `AppErrorTransform`: the key goes in full, as the app composed it.
		 */
		it('keeps the key in full on the field the log line reads', async () => {
			vi.mocked(store.acquire).mockResolvedValue(false)

			const error = await service
				.lock('invite:bia@acme.com', {
					retryInterval: 10,
					waitTimeout: 50,
				})
				.catch((caught: unknown) => caught)

			expect((error as LockError).key).toBe('invite:bia@acme.com')
			expect(error).not.toHaveProperty('keyDigest')
			expect(JSON.stringify(error)).toContain('invite:bia@acme.com')
		})
	})
})
