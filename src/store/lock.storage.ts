import { LOCK_DEFAULT_ADAPTER } from '@/lock.constants.js'
import type {
	LockDynamoDbOptions,
	LockModuleOptions,
	LockRedisOptions,
} from '@/lock.types.js'
import { LOCK_TABLE, lockTableName } from '@/table.js'

import { DynamoDbLockStore } from '@/store/dynamodb.store.js'
import type { LockStore } from '@/store/lock.store.js'
import { RedisLockStore } from '@/store/redis.store.js'

/** A store and the connection the library opened for it. */
export type LockStorage = {
	store: LockStore
	/** Closes what was opened here; a client the options brought is left alone. */
	close(): Promise<void>
}

const MIGRATING =
	'see "Migrating from 1.x" in the README of @turystack/nestjs-lock'

/**
 * What a missing package of an adapter becomes. Chained on `import()` itself:
 * a bundler then leaves the package of the adapter not in use as a warning,
 * never a failed build.
 */
const missingPackage = (adapter: string, name: string) => (error: unknown) => {
	throw new Error(
		`[LockModule] the "${adapter}" adapter needs ${name}: pnpm add ${name}`,
		{
			cause: error,
		},
	)
}

/**
 * Opens the storage the options ask for, or says why the application cannot
 * start. The options are read from what arrives at runtime, because a config
 * factory can hand over a value the types never saw.
 */
export async function openLockStorage(
	options: LockModuleOptions,
): Promise<LockStorage> {
	const { adapter, dynamodb, redis } = (options ?? {}) as {
		adapter?: string
		dynamodb?: LockDynamoDbOptions
		redis?: LockRedisOptions
	}

	if (adapter === undefined && redis && !dynamodb) {
		throw new Error(
			`[LockModule] got redis options and no adapter, and the default is "${LOCK_DEFAULT_ADAPTER}" since 2.0: add adapter: "redis" to keep Redis, or replace redis with dynamodb: { tablePrefix } — ${MIGRATING}`,
		)
	}

	switch (adapter ?? LOCK_DEFAULT_ADAPTER) {
		case 'dynamodb':
			return openDynamoDb(dynamodb)
		case 'redis':
			return openRedis(redis)
		default:
			throw new Error(
				`[LockModule] unknown adapter "${adapter}"; use "dynamodb" or "redis"`,
			)
	}
}

async function openDynamoDb(
	options: LockDynamoDbOptions | undefined,
): Promise<LockStorage> {
	const tableName =
		options?.tableName ||
		(options?.tablePrefix && lockTableName(options.tablePrefix))

	if (!options || !tableName) {
		throw new Error(
			`[LockModule] the "dynamodb" adapter, the default since 2.0, needs a table of its own: pass dynamodb: { tablePrefix } with what the names of the environment start with ("dev-acme-" for "${lockTableName('dev-acme-')}"), or use Redis with adapter: "redis" and redis: { url } — ${MIGRATING}`,
		)
	}

	const sdk = await import('@aws-sdk/client-dynamodb').catch(
		missingPackage('dynamodb', '@aws-sdk/client-dynamodb'),
	)
	const { endpoint, now, region } = options
	const own = options.client
		? undefined
		: new sdk.DynamoDBClient({
				...(endpoint && {
					endpoint,
				}),
				...(region && {
					region,
				}),
			})
	const client = (options.client ?? own) as NonNullable<
		LockDynamoDbOptions['client']
	>

	try {
		await assertTable(client, sdk.GetItemCommand, tableName, endpoint)
	} catch (error) {
		own?.destroy()

		throw error
	}

	return {
		close: async () => own?.destroy(),
		store: new DynamoDbLockStore({
			client,
			commands: sdk,
			now,
			tableName,
		}),
	}
}

/**
 * Reads one key of the table, so an application whose table is missing or has
 * another key does not start. A read needs no permission the lock does not
 * already have.
 */
async function assertTable(
	client: NonNullable<LockDynamoDbOptions['client']>,
	GetItemCommand: new (input: never) => unknown,
	tableName: string,
	endpoint: string | undefined,
): Promise<void> {
	const { billingMode, partitionKey, ttlAttribute } = LOCK_TABLE

	try {
		await client.send(
			new GetItemCommand({
				Key: {
					[partitionKey]: {
						S: 'boot-check',
					},
				},
				TableName: tableName,
			} as never),
		)
	} catch (error) {
		const problem = {
			ResourceNotFoundException: 'does not exist, or is still being created',
			ValidationException: `does not fit (${(error as Error).message})`,
		}[(error as Error).name]

		if (!problem) {
			throw error
		}

		const command = (name: string, input: string) =>
			`  aws dynamodb ${name} --table-name ${tableName} ${input}${endpoint ? ` --endpoint-url ${endpoint}` : ''}`

		throw new Error(
			[
				`[LockModule] the DynamoDB table "${tableName}" ${problem}. The lock has a table of its own: declare it in the infrastructure of the project from LOCK_TABLE of @turystack/nestjs-lock/table, or create it with`,
				command(
					'create-table',
					`--billing-mode ${billingMode} --attribute-definitions AttributeName=${partitionKey},AttributeType=S --key-schema AttributeName=${partitionKey},KeyType=HASH`,
				),
				command(
					'update-time-to-live',
					`--time-to-live-specification Enabled=true,AttributeName=${ttlAttribute}`,
				),
			].join('\n'),
			{
				cause: error,
			},
		)
	}
}

async function openRedis(
	options: LockRedisOptions | undefined,
): Promise<LockStorage> {
	if (!options?.url) {
		throw new Error(
			'[LockModule] the "redis" adapter needs redis.url, e.g. redis://localhost:6379',
		)
	}

	const { Redis } = await import('ioredis').catch(
		missingPackage('redis', 'ioredis'),
	)
	const client = new Redis(options.url)

	return {
		close: async () => {
			// `quit` waits for the answers still on their way; a connection that is
			// not up would keep it waiting instead.
			if (client.status === 'ready') {
				await client.quit()
			} else {
				client.disconnect()
			}
		},
		store: new RedisLockStore(client),
	}
}
