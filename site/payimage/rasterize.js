export function payImagePng(image) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth * 2;
    canvas.height = image.naturalHeight * 2;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas is unavailable');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('png encode failed'))), 'image/png');
  });
}

export function downloadBlob(blob, filename, doc = globalThis.document) {
  if (!blob || !doc?.createElement) return false;
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = String(filename ?? 'download');
  anchor.rel = 'noopener';
  anchor.hidden = true;
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

export function pngFileFromBlob(blob, filename) {
  if (!blob || typeof globalThis.File !== 'function') return null;
  return new globalThis.File([blob], String(filename ?? 'image.png'), { type: 'image/png' });
}

export function canSharePng(blob, filename, nav = globalThis.navigator) {
  const file = pngFileFromBlob(blob, filename);
  if (!file || typeof nav?.canShare !== 'function') return false;
  try {
    return nav.canShare({ files: [file] }) === true;
  } catch {
    return false;
  }
}

export async function sharePng(blob, { filename, title = '', text = '' } = {}, nav = globalThis.navigator) {
  if (!canSharePng(blob, filename, nav) || typeof nav?.share !== 'function') return 'unsupported';
  const file = pngFileFromBlob(blob, filename);
  try {
    await nav.share({ files: [file], title, text });
    return 'shared';
  } catch (error) {
    if (String(error?.name ?? '') === 'AbortError') return 'cancelled';
    return 'failed';
  }
}
