import encodeQR from 'qr';

export const QR_BORDER = 2;
export const QR_ECC = 'high';

export function qrMatrix(text, { border = QR_BORDER, ecc = QR_ECC } = {}) {
  const value = String(text ?? '');
  if (!value.trim()) throw new Error('payimage: qr text required');
  const matrix = encodeQR(value, 'raw', { border, ecc });
  return matrix.map((row) => row.map((cell) => cell === true));
}

export function qrPath(matrix, { x = 0, y = 0, module: px = 1 } = {}) {
  const parts = [];
  for (let r = 0; r < matrix.length; r += 1) {
    const row = matrix[r];
    let start = -1;
    for (let c = 0; c <= row.length; c += 1) {
      const on = c < row.length && row[c] === true;
      if (on) {
        if (start < 0) start = c;
      } else if (start >= 0) {
        const run = c - start;
        parts.push(`M${x + start * px} ${y + r * px}h${run * px}v${px}h-${run * px}z`);
        start = -1;
      }
    }
  }
  return parts.join('');
}

export function qrOverlayModules(modules, border = QR_BORDER) {
  const data = Math.max(3, modules - border * 2);
  return Math.max(3, Math.floor(data / 3));
}

export function qrLayout(text, { box = 600, border = QR_BORDER, ecc = QR_ECC } = {}) {
  const matrix = qrMatrix(text, { border, ecc });
  const modules = matrix.length;
  const module = Math.max(1, Math.floor(box / modules));
  const size = module * modules;
  const overlayModules = qrOverlayModules(modules, border);
  return {
    matrix,
    modules,
    module,
    size,
    border,
    ecc,
    overlayModules,
    overlaySize: overlayModules * module,
  };
}
