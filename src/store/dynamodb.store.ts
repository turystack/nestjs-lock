import { createHash } from 'node:crypto'

import { LOCK_TABLE } from '@/table.js'

import type { LockStore } from '@/store/lock.store.js'

const MAX_PARTITION_KEY_BYTES = 2_048

/**
 * `valid_until` is epoch milliseconds and decides whether the lock is held:
 * an expired item stays in the table until AWS deletes it, days later.
 * `expires_at` is the same instant in seconds, for that deletion only.
 */
const ATTRIBUTE_NAMES = {
	'#expiresAt': LOCK_TABLE.ttlAttribute,
	'#pk': LOCK_TABLE.partitionKey,
	'#token': 'token',
	'#validUntil': 'valid_until',
} as const

const FREE = 'attribute_not_exists(#pk) OR #validUntil <= :now'
const OWN = '#token = :token AND #validUntil > :now'

type AttributeValue = {
	N?: string
	S?: string
}

type Item = Record<string, AttributeValue>

type CommandClass = new (input: never) => unknown

/** The command classes of `@aws-sdk/client-dynamodb` the store sends. */
export type DynamoDbLockCommands = {
	DeleteItemCommand: CommandClass
	GetItemCommand: CommandClass
	PutItemCommand: CommandClass
	UpdateItemCommand: CommandClass
}

export type DynamoDbLockStoreOptions = {
	/** A `DynamoDBClient`, or anything with its `send`. */
	client: {
		send(command: unknown): Promise<unknown>
	}
	/** The SDK module itself: `await import('@aws-sdk/client-dynamodb')`. */
	commands: DynamoDbLockCommands
	/** A table of the shape of `LOCK_TABLE`. */
	tableName: string
	/** Current time, epoch milliseconds. Defaults to `Date.now`. */
	now?: () => number
}

const text = (value: string): AttributeValue => ({
	S: value,
})

const number = (value: number): AttributeValue => ({
	N: String(value),
})

/** The key itself; its digest when it is longer than DynamoDB takes. */
const partitionKey = (key: string) =>
	Buffer.byteLength(key) <= MAX_PARTITION_KEY_BYTES
		? key
		: `sha256:${createHash('sha256').update(key).digest('hex')}`

/**
 * {@link LockStore} on one DynamoDB table (low-level
 * `@aws-sdk/client-dynamodb`): one item per lock, and every condition is part
 * of the write itself, so of any number of callers exactly one wins.
 */
export class DynamoDbLockStore implements LockStore {
	private readonly now: () => number

	constructor(private readonly options: DynamoDbLockStoreOptions) {
		this.now = options.now ?? Date.now
	}

	async acquire(
		key: string,
		token: string,
		timeToLiveMilliseconds: number,
	): Promise<boolean> {
		const now = this.now()
		const validUntil = now + timeToLiveMilliseconds

		const refusal = await this.write(this.options.commands.PutItemCommand, {
			ConditionExpression: FREE,
			ExpressionAttributeNames: this.names(FREE),
			ExpressionAttributeValues: {
				':now': number(now),
			},
			Item: {
				expires_at: number(Math.ceil(validUntil / 1_000)),
				pk: text(partitionKey(key)),
				token: text(token),
				valid_until: number(validUntil),
			},
			ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
		})

		if (!refusal) {
			return true
		}

		// The client sends a write again when its answer got lost: the item that
		// refuses the second one is this very lock.
		const holder = refusal.item ?? (await this.read(key))

		return holder?.token?.S === token
	}

	async isHeld(key: string): Promise<boolean> {
		const item = await this.read(key)

		return Number(item?.valid_until?.N ?? 0) > this.now()
	}

	async renew(
		key: string,
		token: string,
		timeToLiveMilliseconds: number,
	): Promise<boolean> {
		const now = this.now()
		const validUntil = now + timeToLiveMilliseconds
		const update = 'SET #validUntil = :validUntil, #expiresAt = :expiresAt'

		const refusal = await this.write(this.options.commands.UpdateItemCommand, {
			ConditionExpression: OWN,
			ExpressionAttributeNames: this.names(`${OWN} ${update}`),
			ExpressionAttributeValues: {
				':expiresAt': number(Math.ceil(validUntil / 1_000)),
				':now': number(now),
				':token': text(token),
				':validUntil': number(validUntil),
			},
			Key: this.keyOf(key),
			UpdateExpression: update,
		})

		return !refusal
	}

	async release(key: string, token: string): Promise<boolean> {
		const refusal = await this.write(this.options.commands.DeleteItemCommand, {
			ConditionExpression: OWN,
			ExpressionAttributeNames: this.names(OWN),
			ExpressionAttributeValues: {
				':now': number(this.now()),
				':token': text(token),
			},
			Key: this.keyOf(key),
		})

		return !refusal
	}

	private keyOf(key: string): Item {
		return {
			[LOCK_TABLE.partitionKey]: text(partitionKey(key)),
		}
	}

	/** Only the names an expression uses: DynamoDB refuses one left over. */
	private names(expression: string): Record<string, string> {
		return Object.fromEntries(
			Object.entries(ATTRIBUTE_NAMES).filter(([placeholder]) =>
				expression.includes(placeholder),
			),
		)
	}

	private async read(key: string): Promise<Item | undefined> {
		const response = (await this.options.client.send(
			new this.options.commands.GetItemCommand({
				ConsistentRead: true,
				Key: this.keyOf(key),
				TableName: this.options.tableName,
			} as never),
		)) as {
			Item?: Item
		}

		return response.Item
	}

	/** Answers nothing when the write landed, or what its condition found. */
	private async write(
		Command: CommandClass,
		input: Record<string, unknown>,
	): Promise<
		| {
				item?: Item
		  }
		| undefined
	> {
		try {
			await this.options.client.send(
				new Command({
					...input,
					TableName: this.options.tableName,
				} as never),
			)

			return undefined
		} catch (error) {
			const isRefused =
				error instanceof Error &&
				error.name === 'ConditionalCheckFailedException'

			if (!isRefused) {
				throw error
			}

			return {
				item: (
					error as Error & {
						Item?: Item
					}
				).Item,
			}
		}
	}
}
