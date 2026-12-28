/**
 * Storage port of the lock. Each operation is one atomic step on the storage,
 * and `token` is the identity of one acquisition: nobody else's lock is ever
 * renewed or released.
 */
export interface LockStore {
	/**
	 * Takes `key` for `token` when nobody holds it.
	 * @returns `true` if `token` holds the key now.
	 */
	acquire(
		key: string,
		token: string,
		timeToLiveMilliseconds: number,
	): Promise<boolean>

	/** Whether anyone holds `key`. A read: what a caller that waits asks. */
	isHeld(key: string): Promise<boolean>

	/**
	 * Gives the lock a new time to live, counted from now.
	 * @returns `false`, changing nothing, when `token` no longer holds the key.
	 */
	renew(
		key: string,
		token: string,
		timeToLiveMilliseconds: number,
	): Promise<boolean>

	/**
	 * Frees `key`.
	 * @returns `false`, changing nothing, when `token` no longer holds the key.
	 */
	release(key: string, token: string): Promise<boolean>
}
