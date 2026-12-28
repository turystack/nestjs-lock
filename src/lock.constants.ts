/** DI token for the resolved {@link LockModuleOptions}. */
export const LOCK_MODULE_OPTIONS = Symbol('LOCK_MODULE_OPTIONS')

/** DI token for the open {@link LockStorage}: the store and its connection. */
export const LOCK_STORAGE = Symbol('LOCK_STORAGE')

/** DI token for the active {@link LockStore}. */
export const LOCK_STORE = Symbol('LOCK_STORE')

/** Storage used when the options name no adapter. */
export const LOCK_DEFAULT_ADAPTER = 'dynamodb'

/** Prefix of every key of the lock on Redis, which has no tables. */
export const LOCK_REDIS_PREFIX = 'lock:'
