import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const overlay = `<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
  <rect width="1200" height="630" fill="#07100d" opacity="0.76"/>
  <path d="M90 105h68" stroke="#e25b37" stroke-width="7"/>
  <text x="85" y="305" font-size="144" fill="#fff7ee" font-family="Georgia,serif">Ember</text>
  <text x="92" y="388" font-size="32" fill="#d5dfd9" font-family="sans-serif">Notes, projects &amp; ideas.</text>
  <text x="92" y="540" font-size="22" fill="#adbbb2" font-family="monospace">ember-space.pages.dev</text>
</svg>`;
await sharp(fileURLToPath(new URL('src/assets/ember-hero.webp', root)))
  .resize(1200, 630, { fit: 'cover' }).composite([{ input: Buffer.from(overlay) }])
  .png().toFile(fileURLToPath(new URL('public/og-default.png', root)));
console.log('Generated public/og-default.png (1200 × 630).');
