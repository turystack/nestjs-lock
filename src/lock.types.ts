/** Options for {@link LockService.lock}. */
export type LockOptions = {
	/** Time-to-live for the lock key in milliseconds. Defaults to 10 000 (10 s). */
	timeToLiveMilliseconds?: number
	/** Maximum time to wait for the lock in milliseconds. Defaults to 5 000 (5 s); `0` tries once. */
	waitTimeout?: number
	/** Interval between retry attempts in milliseconds. Defaults to 100. */
	retryInterval?: number
}

/** What {@link LockService.lock} answers: the only handle on that lock. */
export type AcquiredLock = {
	/**
	 * Gives the lock a new time to live, counted from now — the one it was
	 * taken with, or `timeToLiveMilliseconds`. Call it between the steps of
	 * long work.
	 *
	 * @throws {LockLostError} If the lock expired or belongs to someone else: stop the work.
	 */
	renew: (timeToLiveMilliseconds?: number) => Promise<void>
	/** Releases the lock, if it is still this one. */
	unlock: () => Promise<void>
}

/** Resolves the key of {@link Lock} from the arguments of the method. */
export type LockKeyResolver<T extends unknown[] = unknown[]> =
	| string
	| ((methodArguments: T) => string | Promise<string>)

/** The DynamoDB table behind the `'dynamodb'` adapter: `LOCK_TABLE`. */
export type LockDynamoDbOptions = (
	| {
			/**
			 * What the names of the environment start with, `<stage>-<project>-`:
			 * the table is `<prefix>lock`.
			 */
			tablePrefix: string
			tableName?: never
	  }
	| {
			/** The whole name, for a table named another way. */
			tableName: string
			tablePrefix?: never
	  }
) & {
	/**
	 * A `DynamoDBClient` of `@aws-sdk/client-dynamodb`, closed by whoever
	 * created it. Without it the module creates one from `region` and
	 * `endpoint`, and closes it with the application.
	 */
	client?: {
		send(command: unknown): Promise<unknown>
	}
	/** Region of the created client. */
	region?: string
	/** Endpoint of the created client — a local emulator only. */
	endpoint?: string
	/**
	 * Current time, epoch milliseconds. Every expiry is written and checked
	 * with it. Defaults to `Date.now`.
	 */
	now?: () => number
}

/** The Redis server behind the `'redis'` adapter. */
export type LockRedisOptions = {
	/** Connection URL (e.g. `redis://localhost:6379`). */
	url: string
}

/**
 * Options for {@link LockModule.register}: one storage adapter and its own
 * config. DynamoDB is the default; Redis is chosen by name.
 *
 * @example
 * ```ts
 * LockModule.register({ dynamodb: { tablePrefix: 'dev-acme-' } })
 *
 * LockModule.register({ adapter: 'redis', redis: { url: 'redis://localhost:6379' } })
 * ```
 */
export type LockModuleOptions =
	| {
			/** Storage adapter. `'dynamodb'` when omitted. */
			adapter?: 'dynamodb'
			/** The table of the `'dynamodb'` adapter. */
			dynamodb: LockDynamoDbOptions
	  }
	| {
			/** Storage adapter. */
			adapter: 'redis'
			/** The connection of the `'redis'` adapter. */
			redis: LockRedisOptions
	  }
