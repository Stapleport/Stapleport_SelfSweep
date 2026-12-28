import { notifyWebhook } from '@stapleport/worker-kit';

export function notify(env, event) {
  return notifyWebhook({
    url: String(env.WEBHOOK_URL ?? '').trim(),
    source: 'stapleport-selfsweep',
    payload: event,
    timeoutMs: 8000,
    log: (m) => console.log(`[selfsweep] ${m}`),
  });
}
