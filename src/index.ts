export {
	LOCK_DEFAULT_ADAPTER,
	LOCK_MODULE_OPTIONS,
	LOCK_STORE,
} from '@/lock.constants.js'
export { Lock } from '@/lock.decorator.js'
export { LockError, LockLostError } from '@/lock.errors.js'
export { LockModule } from '@/lock.module.js'
export { LockService } from '@/lock.service.js'
export type {
	AcquiredLock,
	LockDynamoDbOptions,
	LockKeyResolver,
	LockModuleOptions,
	LockOptions,
	LockRedisOptions,
} from '@/lock.types.js'
export { LOCK_TABLE, lockTableName } from '@/table.js'

export type { LockStore } from '@/store/lock.store.js'
