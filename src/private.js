import { DurableObject } from 'cloudflare:workers'
import { createMerchantDispatch } from './portable/worker-kit/merchant-dispatch.js'
import worker from './worker.js'

export class MerchantSigner extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.runtime = { ...env, scheduleStorage: ctx.storage, dispatch: createMerchantDispatch({ storage: ctx.storage }) }
  }

  async fetch(request) {
    return worker.fetch(request, this.runtime, this.ctx)
  }

  async tick() {
    await worker.scheduled(null, this.runtime, this.ctx)
  }
}

export default {
  async fetch(request, env) {
    return env.SWEEP_ENGINE.getByName('signer').fetch(request)
  },
  async scheduled(controller, env) {
    await env.SWEEP_ENGINE.getByName('signer').tick()
  },
}
