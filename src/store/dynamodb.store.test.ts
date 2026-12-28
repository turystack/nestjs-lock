import * as sdk from '@aws-sdk/client-dynamodb'
import { describe, expect, it, vi } from 'vitest'

import { DynamoDbLockStore } from '@/store/dynamodb.store.js'

const NOW = 1_800_000_000_123
const TABLE = 'dev-acme-lock'

type Sent = {
	input: Record<string, unknown>
}

function createStore() {
	const send = vi.fn(async (_command: unknown): Promise<unknown> => ({}))
	const store = new DynamoDbLockStore({
		client: {
			send,
		},
		commands: sdk,
		now: () => NOW,
		tableName: TABLE,
	})

	return {
		send,
		sent: (index = 0) => send.mock.calls[index]?.[0] as Sent,
		store,
	}
}

const refusal = (token?: string) =>
	new sdk.ConditionalCheckFailedException({
		$metadata: {},
		message: 'The conditional request failed',
		...(token && {
			Item: {
				token: {
					S: token,
				},
			},
		}),
	})

describe('DynamoDbLockStore', () => {
	it('takes a free or expired key in one conditional write', async () => {
		const { send, sent, store } = createStore()

		expect(await store.acquire('order:1', 'mine', 1_500)).toBe(true)
		expect(send).toHaveBeenCalledTimes(1)
		expect(sent()).toBeInstanceOf(sdk.PutItemCommand)
		expect(sent().input).toEqual({
			ConditionExpression: 'attribute_not_exists(#pk) OR #validUntil <= :now',
			ExpressionAttributeNames: {
				'#pk': 'pk',
				'#validUntil': 'valid_until',
			},
			ExpressionAttributeValues: {
				':now': {
					N: String(NOW),
				},
			},
			Item: {
				// Rounded up: AWS never deletes a lock that is still held.
				expires_at: {
					N: '1800000002',
				},
				pk: {
					S: 'order:1',
				},
				token: {
					S: 'mine',
				},
				valid_until: {
					N: String(NOW + 1_500),
				},
			},
			ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
			TableName: TABLE,
		})
	})

	it('tells its own lock, written twice by the client, from the lock of another', async () => {
		const { send, store } = createStore()

		send.mockRejectedValueOnce(refusal('mine'))
		expect(await store.acquire('order:1', 'mine', 1_000)).toBe(true)

		send.mockRejectedValueOnce(refusal('theirs'))
		expect(await store.acquire('order:1', 'mine', 1_000)).toBe(false)
		expect(send).toHaveBeenCalledTimes(2)
	})

	it('reads the holder when the refusal does not bring it', async () => {
		const { send, sent, store } = createStore()
		send.mockRejectedValueOnce(refusal()).mockResolvedValueOnce({
			Item: {
				token: {
					S: 'mine',
				},
			},
		})

		expect(await store.acquire('order:1', 'mine', 1_000)).toBe(true)
		expect(sent(1)).toBeInstanceOf(sdk.GetItemCommand)
		expect(sent(1).input).toMatchObject({
			ConsistentRead: true,
		})
	})

	it('finds a lock held until its time, whatever the table still has', async () => {
		const { send, store } = createStore()
		const heldUntil = (validUntil: number) =>
			send.mockResolvedValueOnce({
				Item: {
					valid_until: {
						N: String(validUntil),
					},
				},
			})

		heldUntil(NOW + 1)
		expect(await store.isHeld('order:1')).toBe(true)
		heldUntil(NOW)
		expect(await store.isHeld('order:1')).toBe(false)
		expect(await store.isHeld('order:1')).toBe(false)
	})

	it('renews and releases only what the token holds', async () => {
		const { send, sent, store } = createStore()
		const own = '#token = :token AND #validUntil > :now'

		expect(await store.renew('order:1', 'mine', 2_000)).toBe(true)
		expect(sent(0)).toBeInstanceOf(sdk.UpdateItemCommand)
		expect(sent(0).input).toMatchObject({
			ConditionExpression: own,
			ExpressionAttributeValues: {
				':token': {
					S: 'mine',
				},
				':validUntil': {
					N: String(NOW + 2_000),
				},
			},
			UpdateExpression:
				'SET #validUntil = :validUntil, #expiresAt = :expiresAt',
		})
		expect(await store.release('order:1', 'mine')).toBe(true)
		expect(sent(1)).toBeInstanceOf(sdk.DeleteItemCommand)
		expect(sent(1).input).toMatchObject({
			ConditionExpression: own,
		})

		send.mockRejectedValue(refusal())
		expect(await store.renew('order:1', 'mine', 2_000)).toBe(false)
		expect(await store.release('order:1', 'mine')).toBe(false)
	})

	it('stores the digest of a key longer than DynamoDB takes', async () => {
		const { sent, store } = createStore()

		await store.isHeld('k'.repeat(2_048))
		await store.isHeld('k'.repeat(2_049))

		expect(sent(0).input).toMatchObject({
			Key: {
				pk: {
					S: 'k'.repeat(2_048),
				},
			},
		})
		expect(sent(1).input).toMatchObject({
			Key: {
				pk: {
					S: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
				},
			},
		})
	})

	it('lets an error of AWS through', async () => {
		const { send, store } = createStore()
		send.mockRejectedValue(new Error('throttled'))

		await expect(store.acquire('order:1', 'mine', 1_000)).rejects.toThrow(
			'throttled',
		)
		await expect(store.release('order:1', 'mine')).rejects.toThrow('throttled')
	})
})
