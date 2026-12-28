/**
 * The DynamoDB table of the lock, for whoever creates it: the infrastructure
 * of the project and the local environment. It is this library's alone.
 *
 * `partitionKey` is the only key, a String. `ttlAttribute` is a Number, epoch
 * seconds. This entry (`@turystack/nestjs-lock/table`) loads neither Nest nor
 * the AWS SDK.
 */
export const LOCK_TABLE = {
	billingMode: 'PAY_PER_REQUEST',
	name: 'lock',
	partitionKey: 'pk',
	ttlAttribute: 'expires_at',
} as const

/**
 * The table of an environment: `lockTableName('dev-acme-')` is
 * `dev-acme-lock`.
 */
export const lockTableName = (tablePrefix: string): string =>
	`${tablePrefix}${LOCK_TABLE.name}`
