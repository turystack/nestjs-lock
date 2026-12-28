<div align="center">
  <a href="https://tury.dev"><img src="https://tury.dev/logo.svg" alt="Turystack" width="88" height="88" /></a>
  <h1>@turystack/nestjs-lock</h1>
  <p>Distributed locks for NestJS, on DynamoDB or Redis.</p>
  <p>
    <a href="https://www.npmjs.com/package/@turystack/nestjs-lock"><img src="https://img.shields.io/npm/v/@turystack/nestjs-lock" alt="npm version" /></a>
    <a href="https://github.com/turystack/nestjs-lock/actions/workflows/typecheck.yml"><img src="https://github.com/turystack/nestjs-lock/actions/workflows/typecheck.yml/badge.svg?branch=main" alt="Typecheck and Lint" /></a>
    <a href="https://github.com/turystack/nestjs-lock/actions/workflows/tests.yml"><img src="https://github.com/turystack/nestjs-lock/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests" /></a>
    <a href="https://github.com/turystack/nestjs-lock/actions/workflows/build.yml"><img src="https://github.com/turystack/nestjs-lock/actions/workflows/build.yml/badge.svg?branch=main" alt="Build" /></a>
    <a href="https://github.com/turystack/nestjs-lock/actions/workflows/tests.yml"><img src="https://img.shields.io/badge/coverage-%E2%89%A585%25%20per%20file-brightgreen" alt="Coverage of at least 85% in every file" /></a>
    <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" /></a>
    <a href="https://github.com/turystack/nestjs-lock/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  </p>
  <p>
    <a href="https://tury.dev/libs/nestjs-lock">Documentation</a> ·
    <a href="https://www.npmjs.com/package/@turystack/nestjs-lock">npm</a> ·
    <a href="https://github.com/turystack/nestjs-lock/issues">Issues</a>
  </p>
</div>

## What it solves

Distributed locking for NestJS on a DynamoDB table of its own, the default, or on Redis.

- **One process at a time** on the work that needs it, across every instance.
- **A lock always ends:** it has a time to live, so a crashed process does not hold it.
- **Long work:** `renew()` keeps the lock, and `LockLostError` says when it was lost.
- **A service or a decorator**, on the same options.

## Installation

```bash
pnpm add @turystack/nestjs-lock
```

### Peer dependencies

The host application provides these:

```bash
pnpm add @nestjs/common @nestjs/core @turystack/exceptions @turystack/nestjs-config reflect-metadata
```

Plus the package of the adapter it uses, loaded only by that adapter:

```bash
pnpm add @aws-sdk/client-dynamodb # adapter 'dynamodb', the default
pnpm add ioredis                  # adapter 'redis'
```

## Example

```ts
import { Injectable, Module } from '@nestjs/common'
import { LockModule, LockService } from '@turystack/nestjs-lock'

@Injectable()
export class OrderService {
  constructor(private readonly lockService: LockService) {}

  async process(order_id: string) {
    const { unlock } = await this.lockService.lock(`order:${order_id}`, {
      timeToLiveMilliseconds: 10_000,
      waitTimeout: 5_000,
    })

    try {
      // one process at a time
    } finally {
      await unlock()
    }
  }
}

@Module({
  imports: [
    LockModule.register({ dynamodb: { tablePrefix: 'dev-acme-' } }), // the table dev-acme-lock
  ],
  providers: [OrderService],
})
export class AppModule {}
```

## Adapters

```ts
LockModule.register((config) => ({
  dynamodb: { tablePrefix: config.get('DYNAMODB_TABLE_PREFIX') }, // dev-acme- → dev-acme-lock
}))

LockModule.register((config) => ({
  adapter: 'redis',
  redis: { url: config.get('REDIS_URL') },
}))
```

`dynamodb` takes `tableName` in place of `tablePrefix` for a table named another way, and also `region`, `endpoint` (a local emulator), a `client` of your own and `now`, the clock every expiry is written and checked with. On Redis, which has no tables, every key is under `lock:`. One behaviour suite runs on both.

## Table

The library has a table of its own, `<stage>-<project>-lock`. No other library reads or writes it.

| Part | Value |
|---|---|
| Partition key | `pk` (S), no sort key |
| Billing | on-demand |
| TTL attribute | `expires_at` (N, epoch **seconds**) |
| Item | `pk` (the key, or its SHA-256 over 2048 bytes), `token`, `valid_until` (N, epoch ms), `expires_at` |

Whoever creates it reads the definition from `@turystack/nestjs-lock/table`, an entry that loads neither Nest nor the AWS SDK:

```ts
import { LOCK_TABLE, lockTableName } from '@turystack/nestjs-lock/table'

new aws.dynamodb.Table('Lock', {
  attributes: [{ name: LOCK_TABLE.partitionKey, type: 'S' }],
  billingMode: LOCK_TABLE.billingMode,
  hashKey: LOCK_TABLE.partitionKey,
  name: lockTableName(`${stage}-${project}-`),
  ttl: { attributeName: LOCK_TABLE.ttlAttribute, enabled: true },
})
```

At boot the module reads one key of the table. When the table is missing, the application does not start, and the error has the two `aws dynamodb` commands that create it. The role needs `GetItem`, `PutItem`, `UpdateItem` and `DeleteItem`.

A lock is taken by one conditional write and expires by its time to live, compared with the clock on every attempt — a lock that expired is free even while AWS has not deleted its item.

## Limits of DynamoDB

- **Clocks**: the time comes from the processes themselves. Keep their clocks synchronized, and the time to live well above the difference between them.
- **Every call is paid**: taking, renewing and releasing are one write each, a refused attempt included; waiting is one read per `retryInterval`.
- **Slower than Redis**: a few milliseconds per call, over HTTP, against well under one.
- **One key takes about 1000 writes per second.** Past that AWS throttles, the SDK retries and the error reaches you.

Switch to Redis when one of these was measured as the problem, not expected: until then it is one more service to run, secure and pay for.

When what two processes compete for is a row of the database, lock the row: it is released with the transaction and costs nothing here.

`timeToLiveMilliseconds` is exact: a value that is no positive number throws a `RangeError`.

## Documentation

Options, API reference and examples:

**https://tury.dev/libs/nestjs-lock**

## Development

```bash
pnpm install
pnpm typecheck
pnpm check
pnpm test
pnpm services:up && pnpm test:e2e # Valkey and DynamoDB Local, in Docker
pnpm build
```

## License

[MIT](https://github.com/turystack/nestjs-lock/blob/main/LICENSE) © Turystack
