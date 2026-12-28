# Lock

Distributed lock module with decorator support, on a DynamoDB table of its own (the default) or on Redis.

## Setup

Register the module **once** in the app root. Registration is global: domain services in monorepo libs just inject `LockService` without importing anything.

```ts
import { ConfigModule, defineConfigSchema, envSchema } from '@turystack/nestjs-config'
import { LockModule } from '@turystack/nestjs-lock'

export const configSchema = defineConfigSchema({
  ...envSchema('DYNAMODB_TABLE_PREFIX'),
})

declare module '@turystack/nestjs-config' {
  interface ConfigSchemaRegistry {
    schema: typeof configSchema
  }
}

@Module({
  imports: [
    ConfigModule.register({ schema: configSchema }),
    LockModule.register((config) => ({
      // dev-acme- → the table dev-acme-lock, created from LOCK_TABLE.
      dynamodb: { tablePrefix: config.get('DYNAMODB_TABLE_PREFIX') },
    })),
  ],
})
class AppModule {}
```

For Redis, `{ adapter: 'redis', redis: { url: config.get('REDIS_URL') } }`. The table and the limits of DynamoDB are in the README.

`register` also accepts a plain options object; the `(config) => options` form injects the `ConfigService` from `@turystack/nestjs-config` at boot.

## LockService

Injectable service available after module registration.

```ts
import { LockService } from '@turystack/nestjs-lock'

class OrdersService {
  constructor(private readonly lockService: LockService) {}

  async processOrder(orderId: string) {
    const { unlock } = await this.lockService.lock(`order:${orderId}`, {
      timeToLiveMilliseconds: 10_000,
      waitTimeout: 5_000,
    })

    try {
      // critical section
    } finally {
      await unlock()
    }
  }
}
```

The token of the lock never leaves the call that acquired it: `unlock` and
`renew` act only on that one. Work that outlives `timeToLiveMilliseconds` has
lost the lock and whoever holds it now keeps it: `unlock` logs a warning that
names the key.

Set the time to live above the longest run, or renew it between the steps:

```ts
const { renew, unlock } = await this.lockService.lock(`import:${id}`, { timeToLiveMilliseconds: 30_000 })

try {
  for (const page of pages) {
    await this.importPage(page)
    await renew() // another 30 s from now; LockLostError when it is no longer ours
  }
} finally {
  await unlock()
}
```

A caller that waits only reads the key and writes when it looks free: on
DynamoDB, `waitTimeout / retryInterval` reads at most.

`waitTimeout: 0` is a single attempt: it takes the lock or throws `LockError`
at once.

`LockError` always means someone else holds the lock; an error of the storage is
thrown as it is.

### Methods

| Method | Signature | Description |
|---|---|---|
| `lock` | `lock(key: string, options?: LockOptions): Promise<AcquiredLock>` | Acquire a distributed lock, waiting for it if needed |

## Decorator

### `@Lock(key, options?)`

Acquires the lock before method execution and releases it after (even on error). The key is a static string, or a resolver receiving the method arguments as a tuple. The tuple generic is optional — pass it when you want the arguments typed.

```ts
import { Lock } from '@turystack/nestjs-lock'

class OrdersService {
  @Lock(([orderId]) => `order:${orderId}`, { timeToLiveMilliseconds: 10_000 })
  async processOrder(orderId: string) {
    // automatically locked/unlocked
  }

  // Optionally type the args tuple:
  @Lock<[string]>(([orderId]) => `order:${orderId}`)
  async cancelOrder(orderId: string) {}
}
```

## Types

```ts
type LockOptions = {
  timeToLiveMilliseconds?: number          // Lock time to live in milliseconds (default: 10000)
  waitTimeout?: number  // Max wait time in ms (default: 5000); 0 tries once
  retryInterval?: number // Retry interval in ms (default: 100)
}

type AcquiredLock = {
  renew: (timeToLiveMilliseconds?: number) => Promise<void>
  unlock: () => Promise<void>
}

type LockModuleOptions =
  | {
      adapter?: 'dynamodb' // the default
      dynamodb: {
        tablePrefix: string // or tableName, the whole name
        region?: string
        endpoint?: string // a local emulator only
        client?: DynamoDBClient
        now?: () => number // the clock, epoch milliseconds
      }
    }
  | { adapter: 'redis'; redis: { url: string } }
```

## Errors

| Error | HTTP | `code` | Description |
|---|---|---|---|
| `LockError` | 409 | `lock.not_acquired` | Thrown when lock acquisition times out |
| `LockLostError` | 409 | `lock.lost` | Thrown by `renew` when the lock expired or is someone else's |

`LockError` is a `ConflictError` from `@turystack/exceptions`. An endpoint
that lets it through answers
`{ "status_code": 409, "code": "lock.not_acquired", "message": "The resource is busy. Try again in a moment." }`.
`error.key` is the key in full, as the app composed it (`order:123`): a plain
field, so the log line gets it as `key`. Nothing of the key reaches the body.
