import { describe, expect, it, vi } from 'vitest'

import { RedisLockStore } from '@/store/redis.store.js'

function createStore() {
	const client = {
		eval: vi.fn(),
		exists: vi.fn(),
	}

	return {
		client,
		store: new RedisLockStore(client),
	}
}

describe('RedisLockStore', () => {
	it.each([
		[
			'acquire',
			'NX',
			[
				'1500',
			],
		],
		[
			'renew',
			'PEXPIRE',
			[
				'1500',
			],
		],
		[
			'release',
			'DEL',
			[],
		],
	] as const)(
		'answers whether the script of %s took effect, in one step',
		async (operation, command, extra) => {
			const { client, store } = createStore()
			client.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(0)

			expect(await store[operation]('order:1', 'mine', 1_500)).toBe(true)
			expect(await store[operation]('order:1', 'mine', 1_500)).toBe(false)
			expect(client.eval).toHaveBeenLastCalledWith(
				expect.stringContaining(command),
				1,
				'lock:order:1',
				'mine',
				...extra,
			)
		},
	)

	it('asks whether the key is there', async () => {
		const { client, store } = createStore()
		client.exists.mockResolvedValueOnce(1).mockResolvedValueOnce(0)

		expect(await store.isHeld('order:1')).toBe(true)
		expect(await store.isHeld('order:1')).toBe(false)
		expect(client.exists).toHaveBeenCalledWith('lock:order:1')
	})
})
