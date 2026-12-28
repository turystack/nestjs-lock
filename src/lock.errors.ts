import { ConflictError } from '@turystack/exceptions'

/**
 * Thrown when a distributed lock cannot be acquired within the wait timeout.
 * HTTP 409, code `lock.not_acquired`, serialized by `AppErrorTransform` as
 * `{ status_code: 409, code: 'lock.not_acquired', message }`.
 *
 * `key` is the key in full, as the app composed it (`order:123:payment`) — a
 * plain field, so `AppErrorTransform` writes it to the log line as `key`;
 * nothing of the key reaches the API body.
 */
export class LockError extends ConflictError {
	static readonly code = 'lock.not_acquired'

	override readonly name = 'LockError'

	/** The key, in full — for the log line, not the API body. */
	readonly key: string

	constructor(key: string) {
		super(
			'The resource is busy. Try again in a moment.',
			undefined,
			LockError.code,
		)
		this.key = key
	}
}

/**
 * Thrown by `renew` when the lock is no longer this caller's: it expired, and
 * someone else may hold it. HTTP 409, code `lock.lost`. The work it protected
 * has to stop. `key` is the key in full, for the log line, as in
 * {@link LockError}.
 */
export class LockLostError extends ConflictError {
	static readonly code = 'lock.lost'

	override readonly name = 'LockLostError'

	/** The key, in full — for the log line, not the API body. */
	readonly key: string

	constructor(key: string) {
		super(
			'The operation took too long and was interrupted. Try again.',
			undefined,
			LockLostError.code,
		)
		this.key = key
	}
}
