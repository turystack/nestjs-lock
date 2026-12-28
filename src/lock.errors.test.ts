import { stripVTControlCharacters } from 'node:util'

import type { ArgumentsHost } from '@nestjs/common'
import { AppErrorTransform } from '@turystack/nestjs-server'
import { describe, expect, it, vi } from 'vitest'

import { LockError } from '@/lock.errors.js'

/**
 * The body the real `AppErrorTransform` of `@turystack/nestjs-server` writes
 * for `error` — the wire, not the instance — and what Nest's logger wrote
 * while it did.
 */
function answer(error: Error): {
	body: unknown
	log: string
} {
	let body: unknown
	const written: string[] = []
	const capture = (chunk: unknown) => {
		written.push(String(chunk))

		return true
	}
	const response = {
		headersSent: false,
		json(sent: unknown) {
			body = sent
			return response
		},
		status() {
			return response
		},
	}
	vi.spyOn(process.stdout, 'write').mockImplementation(capture)
	vi.spyOn(process.stderr, 'write').mockImplementation(capture)

	new AppErrorTransform().catch(error, {
		switchToHttp: () => ({
			getResponse: () => response,
		}),
	} as unknown as ArgumentsHost)

	vi.restoreAllMocks()

	return {
		body,
		log: stripVTControlCharacters(written.join('')),
	}
}

describe('LockError on the wire', () => {
	it('answers status_code, code and message — snake_case, no key', () => {
		const { body } = answer(new LockError('order:ord-1:payment'))

		expect(body).toEqual({
			code: 'lock.not_acquired',
			message: 'The resource is busy. Try again in a moment.',
			status_code: 409,
		})
		expect(body).not.toHaveProperty('statusCode')
		expect(body).not.toHaveProperty('key')
	})
	it('logs the key in full', () => {
		const { log } = answer(new LockError('order:ord-1:payment'))

		expect(log).toContain("key: 'order:ord-1:payment'")
		expect(log).not.toContain('key_digest')
	})
})
