import { describeLockBehavior } from '@/lock.behavior.fixture.js'
import { redisStorage } from '@/storage.fixture.js'

describeLockBehavior(redisStorage)
