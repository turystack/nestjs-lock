import {
	type DynamicModule,
	Inject,
	Injectable,
	Module,
	type OnModuleDestroy,
} from '@nestjs/common'
import { ConfigService } from '@turystack/nestjs-config'

import {
	LOCK_MODULE_OPTIONS,
	LOCK_STORAGE,
	LOCK_STORE,
} from '@/lock.constants.js'
import { LockService } from '@/lock.service.js'
import type { LockModuleOptions } from '@/lock.types.js'

import { type LockStorage, openLockStorage } from '@/store/lock.storage.js'

/**
 * Closes the connection the module opened when the application closes: open, it
 * keeps a seed or a job from ever exiting.
 */
@Injectable()
export class LockConnectionCloser implements OnModuleDestroy {
	constructor(
		@Inject(LOCK_STORAGE)
		private readonly storage: LockStorage,
	) {}

	async onModuleDestroy(): Promise<void> {
		await this.storage.close()
	}
}

@Module({})
export class LockModule {
	/**
	 * Registers the lock globally, on a storage of its own: the DynamoDB table
	 * `LOCK_TABLE` describes, or a Redis. The application does not start when
	 * the table is missing. Register it once, in the app root.
	 *
	 * Accepts a plain options object or a `(config) => options` factory that
	 * receives the `ConfigService` from `@turystack/nestjs-config` at boot
	 * (requires `ConfigModule` to be registered).
	 */
	static register(
		options: LockModuleOptions | ((config: ConfigService) => LockModuleOptions),
	): DynamicModule {
		return {
			exports: [
				LockService,
				LOCK_STORE,
			],
			global: true,
			module: LockModule,
			providers: [
				LockService,
				LockConnectionCloser,
				{
					inject: [
						{
							optional: true,
							token: ConfigService,
						},
					],
					provide: LOCK_MODULE_OPTIONS,
					useFactory: (config?: ConfigService) =>
						LockModule._resolveOptions(options, config),
				},
				{
					inject: [
						LOCK_MODULE_OPTIONS,
					],
					provide: LOCK_STORAGE,
					useFactory: openLockStorage,
				},
				{
					inject: [
						LOCK_STORAGE,
					],
					provide: LOCK_STORE,
					useFactory: ({ store }: LockStorage) => store,
				},
			],
		}
	}

	private static _resolveOptions(
		optionsOrFactory:
			| LockModuleOptions
			| ((config: ConfigService) => LockModuleOptions),
		config?: ConfigService,
	): LockModuleOptions {
		if (typeof optionsOrFactory !== 'function') {
			// `register()` of 1.x had no options: Nest takes a provider that is
			// `undefined` for one that failed, and the reason would be lost.
			return optionsOrFactory ?? ({} as LockModuleOptions)
		}

		if (!config) {
			throw new Error(
				'[LockModule] register((config) => ...) requires ConfigModule (@turystack/nestjs-config) to be registered',
			)
		}

		return optionsOrFactory(config)
	}
}
