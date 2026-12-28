import { formatAmountDisplay } from './amount-display.js';
import { chainName as resolveChainName } from './chainnames.js';
import { eip681Uri, isNativeToken } from './eip681.js';
import { qrLayout, qrPath } from './qr.js';

const BASE_WIDTH = 1080;
const MIN_WIDTH = 640;
const MARGIN = 36;
const QR_BOX = 600;
const ASSET_LOGO_SIZE = 56;
const ASSET_LOGO_GAP = 20;
const SYMBOL_SIZE = 34;
const CHAIN_SIZE = 26;
const CHAIN_GAP = 16;
const INK = '#0f172a';
const MUTED = '#64748b';
const FAINT = '#94a3b8';
const TOKEN_BADGE = { initial: 'T', bg: '#0f766e', fg: '#ffffff' };
const CHAIN_BADGE = { initial: 'C', bg: '#1d4ed8', fg: '#ffffff' };
export const FONT_ZH = "'PingFang SC','Noto Sans CJK SC','Microsoft YaHei',sans-serif";
export const FONT_EN = "-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
export const FONT_MONO = "'SF Mono','JetBrains Mono',Menlo,Consolas,monospace";
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function num(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 1000) / 1000);
}

function clampWidth(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return BASE_WIDTH;
  return Math.min(BASE_WIDTH, Math.max(MIN_WIDTH, Math.ceil(n)));
}

function glyphEm(char) {
  const code = char.codePointAt(0);
  if (code >= 0x2e80) return 1;
  if (char === ' ') return 0.28;
  if ('.,:;|!iIlj\'`()[]{}·'.includes(char)) return 0.3;
  if ('MW@%&'.includes(char)) return 0.92;
  if (code >= 65 && code <= 90) return 0.66;
  if (code >= 48 && code <= 57) return 0.58;
  if (code >= 97 && code <= 122) return 0.55;
  return 0.5;
}

export function measureText(value, size, { mono = false, weight = 400 } = {}) {
  let em = 0;
  for (const char of String(value ?? '')) {
    if (mono) em += char.codePointAt(0) >= 0x2e80 ? 1 : 0.6;
    else em += glyphEm(char);
  }
  return em * Number(size) * (weight >= 600 ? 1.02 : 1);
}

function text(x, y, content, opts = {}) {
  const {
    size = 24,
    fill = INK,
    weight = 400,
    anchor = 'start',
    family = FONT_ZH,
    spacing = null,
    length = null,
  } = opts;
  const body = escapeXml(content);
  if (body === '') return '';
  const letterSpacing = spacing == null ? '' : ` letter-spacing="${num(spacing)}"`;
  const fitted = length == null ? '' : ` textLength="${num(length)}" lengthAdjust="spacing"`;
  return (
    `<text x="${num(x)}" y="${num(y)}" font-family="${family}" font-size="${num(size)}"` +
    ` font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${letterSpacing}${fitted}>${body}</text>`
  );
}

function firstGlyph(value) {
  const chars = [...String(value ?? '').trim()];
  return chars.length ? chars[0].toUpperCase() : '';
}

function badge(x, y, size, placeholder, label) {
  const cx = x + size / 2;
  const cy = y + size / 2;
  const initial = firstGlyph(label) || placeholder.initial;
  const circle = `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(size / 2)}" fill="${placeholder.bg}"/>`;
  const glyph = text(cx, cy + size * 0.17, initial, {
    size: size * 0.46,
    weight: 700,
    fill: placeholder.fg,
    anchor: 'middle',
  });
  return circle + glyph;
}

function clampText(value, max) {
  const chars = [...String(value ?? '')];
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, max - 1).join('')}…`;
}

function clampToWidth(value, size, maxWidth, opts = {}) {
  const raw = String(value ?? '');
  if (measureText(raw, size, opts) <= maxWidth) return raw;
  const chars = [...raw];
  let out = '';
  for (const char of chars) {
    if (measureText(`${out}${char}…`, size, opts) > maxWidth) break;
    out += char;
  }
  return out ? `${out}…` : '';
}

function amountSize(value) {
  const len = [...String(value ?? '')].length;
  if (len > 20) return 56;
  if (len > 15) return 68;
  if (len > 11) return 80;
  return 96;
}

function centeredText(chunks, factor, x, y, anchor = 'middle', length = null) {
  const runs = chunks.map((chunk, index) => ({
    text: chunk.text,
    size: chunk.size * factor,
    fill: chunk.fill ?? INK,
    weight: chunk.weight ?? 400,
    family: chunk.family ?? FONT_ZH,
    dx: index === 0 ? 0 : chunk.pad ?? 0,
  }));
  const head = runs[0];
  if (runs.length === 1) {
    return text(x, y, head.text, {
      size: head.size,
      fill: head.fill,
      weight: head.weight,
      family: head.family,
      anchor,
      length,
    });
  }
  const spans = runs
    .map((run) => {
      const attrs = [];
      if (run.dx) attrs.push(`dx="${num(run.dx)}"`);
      if (run.size !== head.size) attrs.push(`font-size="${num(run.size)}"`);
      if (run.weight !== head.weight) attrs.push(`font-weight="${run.weight}"`);
      if (run.fill !== head.fill) attrs.push(`fill="${run.fill}"`);
      if (run.family !== head.family) attrs.push(`font-family="${run.family}"`);
      return `<tspan${attrs.length ? ` ${attrs.join(' ')}` : ''}>${escapeXml(run.text)}</tspan>`;
    })
    .join('');
  const fitted = length == null ? '' : ` textLength="${num(length)}" lengthAdjust="spacing"`;
  return (
    `<text x="${num(x)}" y="${num(y)}" font-family="${head.family}" font-size="${num(head.size)}"` +
    ` font-weight="${head.weight}" fill="${head.fill}" text-anchor="${anchor}"${fitted}>${spans}</text>`
  );
}

export function buildPayImageSvg({ lang, address, chainId, chainName, token, symbol, decimals, amountMinimal }) {
  const family = lang === 'en' ? FONT_EN : FONT_ZH;
  const amountDue = lang === 'en' ? 'Amount due' : '应付数量';
  const amountText = amountMinimal > 0n ? formatAmountDisplay(amountMinimal, decimals) : '';
  const assetLine = isNativeToken({ token }) ? '' : token;
  const chain = clampText(resolveChainName({ chainId, lang, fallback: chainName }), 24);
  const prefix = ASSET_LOGO_SIZE + ASSET_LOGO_GAP;
  const symbolWidth = measureText(symbol, SYMBOL_SIZE, { weight: 700 });
  const secondaryWidth = measureText(assetLine, 21, { mono: true });
  const unitWidth = Math.max(measureText(symbol, 48, { weight: 700 }), measureText(amountDue, 26));
  const amountWidth = measureText(amountText, amountSize(amountText), { weight: 700 });
  const canvas = clampWidth(MARGIN * 2 + Math.max(
    measureText(address, 24, { mono: true }),
    amountText ? amountWidth + 32 + unitWidth : 0,
    prefix + symbolWidth + CHAIN_GAP + measureText(chain, CHAIN_SIZE),
    prefix + secondaryWidth,
  ));
  const content = canvas - MARGIN * 2;
  const rightX = canvas - MARGIN;
  const body = [];
  let logoY = MARGIN + 40;
  if (amountText) {
    const labelY = MARGIN + 37;
    const amountY = labelY + 52;
    const amountFont = amountSize(amountText) * Math.min(1, (content - unitWidth - 32) / amountWidth);
    body.push(text(rightX, labelY, amountDue, { size: 26, fill: MUTED, anchor: 'end', family }));
    body.push(text(MARGIN, amountY, amountText, { size: amountFont, weight: 700, family }));
    body.push(text(rightX, amountY, symbol, { size: 48, weight: 700, anchor: 'end', family }));
    logoY = amountY + 18;
  }

  const chainLabel = clampToWidth(chain, CHAIN_SIZE, content - prefix - symbolWidth - CHAIN_GAP);
  const primaryWidth = symbolWidth + CHAIN_GAP + measureText(chainLabel, CHAIN_SIZE);
  const rowLeft = Math.max(MARGIN, (canvas - prefix - Math.max(primaryWidth, secondaryWidth)) / 2);
  const assetTextX = rowLeft + prefix;
  const badgeSize = ASSET_LOGO_SIZE * 0.45;
  const badgeX = rowLeft + ASSET_LOGO_SIZE - badgeSize * 0.8;
  const badgeY = logoY + ASSET_LOGO_SIZE - badgeSize * 0.8;
  body.push(badge(rowLeft, logoY, ASSET_LOGO_SIZE, TOKEN_BADGE, symbol));
  body.push(`<circle cx="${num(badgeX + badgeSize / 2)}" cy="${num(badgeY + badgeSize / 2)}" r="${num(badgeSize / 2 + 3)}" fill="#ffffff"/>`);
  body.push(badge(badgeX, badgeY, badgeSize, CHAIN_BADGE, chain));
  body.push(centeredText([
    { text: symbol, size: SYMBOL_SIZE, weight: 700, family },
    { text: chainLabel, size: CHAIN_SIZE, family, pad: CHAIN_GAP },
  ], 1, assetTextX, logoY + 32, 'start', primaryWidth));
  if (assetLine) {
    body.push(text(assetTextX, logoY + 68, assetLine, { size: 21, fill: FAINT, family: FONT_MONO, length: secondaryWidth }));
  }

  const qrText = eip681Uri({ address, chainId, token, amountMinimal });
  const qr = qrLayout(qrText, { box: Math.min(QR_BOX, content) });
  const qx = Math.round((canvas - qr.size) / 2);
  const qy = Math.ceil((assetLine ? logoY + 68 + 21 * 0.24 : badgeY + badgeSize + 3) + 8);
  const path = qrPath(qr.matrix, { x: qx, y: qy, module: qr.module });
  const centerX = qx + qr.size / 2;
  const centerY = qy + qr.size / 2;
  const inner = qr.overlaySize * 0.72;
  body.push(`<path d="${path}" fill="#000000" shape-rendering="crispEdges"/>`);
  body.push(`<circle cx="${centerX}" cy="${centerY}" r="${qr.overlaySize / 2}" fill="#ffffff"/>`);
  body.push(badge(centerX - inner / 2, centerY - inner / 2, inner, TOKEN_BADGE, symbol));
  const baseline = qy + qr.size + 23;
  body.push(text(canvas / 2, baseline, address, { size: 24, family: FONT_MONO, anchor: 'middle' }));
  const height = baseline + 45;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas}" height="${height}" viewBox="0 0 ${canvas} ${height}">` +
    `<rect width="${canvas}" height="${height}" fill="#ffffff"/>` +
    body.join('') + '</svg>'
  );
}
