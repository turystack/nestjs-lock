import { GetItemCommand } from '@aws-sdk/client-dynamodb'
import { Test } from '@nestjs/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { describeLockBehavior } from '@/lock.behavior.fixture.js'
import { LockModule } from '@/lock.module.js'
import { LockService } from '@/lock.service.js'
import { dynamoDbStorage } from '@/storage.fixture.js'

describeLockBehavior(dynamoDbStorage())

describe('lock · dynamodb, the table', () => {
	const storage = dynamoDbStorage()

	beforeAll(storage.start, 30_000)
	afterAll(storage.stop)

	it('keeps one item per lock, under the key as it is written', async () => {
		const moduleRef = await Test.createTestingModule({
			imports: [
				LockModule.register(storage.options),
			],
		}).compile()
		const itemOf = async (key: string) =>
			(
				await storage.client.send(
					new GetItemCommand({
						ConsistentRead: true,
						Key: {
							pk: {
								S: key,
							},
						},
						TableName: storage.tableName,
					}),
				)
			).Item
		const longest = 'k'.repeat(2_048)

		for (const key of [
			'order:1',
			longest,
		]) {
			const { unlock } = await moduleRef.get(LockService).lock(key)
			expect(Object.keys((await itemOf(key)) ?? {}).sort()).toEqual([
				'expires_at',
				'pk',
				'token',
				'valid_until',
			])
			await unlock()
			expect(await itemOf(key)).toBeUndefined()
		}

		const { unlock } = await moduleRef.get(LockService).lock(`${longest}k`)
		await expect(
			moduleRef.get(LockService).lock(`${longest}k`, {
				waitTimeout: 0,
			}),
		).rejects.toThrow('busy')
		await unlock()
	})

	it('does not start without its table, and says how to create it', async () => {
		await expect(
			Test.createTestingModule({
				imports: [
					LockModule.register({
						dynamodb: {
							client: storage.client,
							tablePrefix: 'nowhere-',
						},
					}),
				],
			}).compile(),
		).rejects.toThrow(
			/"nowhere-lock" does not exist[\s\S]*create-table --table-name nowhere-lock/,
		)
	})
})
