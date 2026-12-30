const leaseTime = 3000;

function openSlots(win) {
  return new Promise((resolve, reject) => {
    const request = win.indexedDB.open('payment-locks', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('slots');
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject();
    };
    request.onsuccess = () => resolve(request.result);
  });
}

function changeSlot(db, key, claim, operation) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('slots', 'readwrite');
    const slots = tx.objectStore('slots');
    const current = slots.get(key);
    let changed = false;
    current.onsuccess = () => {
      const existing = current.result;
      const now = Date.now();
      if (operation === 'claim') {
        const replaced = claim.webLock && existing?.webLock;
        if (!replaced && existing?.expires > now && existing.expires <= now + 2 * leaseTime) return;
      } else if (existing?.owner !== claim.owner) return;
      if (operation === 'release') slots.delete(key);
      else slots.put({ ...claim, expires: now + leaseTime }, key);
      changed = true;
    };
    tx.oncomplete = () => resolve(changed);
    tx.onabort = () => reject(tx.error);
  });
}

async function claimSlot(win, name, webLock) {
  let db;
  try {
    if (!win?.indexedDB) return null;
    const key = await win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(name));
    const claim = { owner: win.crypto.getRandomValues(new Uint32Array(4)).join('-'), webLock };
    db = await openSlots(win);
    if (!await changeSlot(db, key, claim, 'claim')) {
      db.close();
      return false;
    }
    let released = false;
    const renew = setInterval(() => {
      changeSlot(db, key, claim, 'renew').then(renewed => {
        if (!renewed) release();
      }, release);
    }, leaseTime / 3);
    async function release() {
      if (released) return;
      released = true;
      clearInterval(renew);
      win.removeEventListener?.('pagehide', release);
      try { await changeSlot(db, key, claim, 'release'); } catch {}
      db.close();
    }
    win.addEventListener?.('pagehide', release);
    db.onversionchange = release;
    return release;
  } catch {
    db?.close();
    return null;
  }
}

async function withPeerCheck(win, key, run) {
  if (!win) return run();
  let channel;
  let blocked = false;
  let running = false;
  try {
    channel = new win.BroadcastChannel(key);
    const id = win.crypto.getRandomValues(new Uint32Array(4)).join('-');
    channel.onmessage = ({ data }) => {
      if (data?.busy === id && !running) blocked = true;
      if (typeof data?.request !== 'string' || blocked) return;
      if (running || id <= data.request) channel.postMessage({ busy: data.request });
      else blocked = true;
    };
    channel.postMessage({ request: id });
  } catch {
    channel?.close();
    return run();
  }
  try {
    await new Promise(resolve => setTimeout(resolve, 60));
    if (blocked) return false;
    running = true;
    return await run();
  } finally {
    channel.close();
  }
}

export async function withPaymentLock(key, action, win = globalThis) {
  async function coordinate(webLock) {
    const release = await claimSlot(win, key, webLock);
    if (release === false) return false;
    try {
      return await withPeerCheck(win, key, async () => {
        await action();
        return true;
      });
    } finally {
      await release?.();
    }
  }
  let entered = false;
  try {
    const locks = win?.navigator?.locks;
    if (locks?.request) {
      return await locks.request(key, { ifAvailable: true }, lock => {
        entered = true;
        return lock ? coordinate(lock.name === key && lock.mode === 'exclusive') : false;
      });
    }
  } catch (error) {
    if (entered) throw error;
  }
  return coordinate(false);
}
