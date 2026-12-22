// Draws the PNG pictures the router example shows: node scripts/example-images.mjs
import { writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';

const pictures = { dawn: [[255, 190, 160], [120, 150, 220]], noon: [[90, 190, 250], [235, 250, 255]], dusk: [[70, 40, 110], [250, 140, 90]], night: [[8, 12, 40], [50, 70, 130]] };
for (const [name, [a, b]] of Object.entries(pictures)) {
  const png = new PNG({ width: 480, height: 320, colorType: 2 });
  for (let y = 0; y < 320; y++) for (let x = 0; x < 480; x++) {
    const i = (y * 480 + x) * 4, k = y / 319, sun = Math.max(0, 1 - Math.hypot(x - 330, y - 120) / 90) ** 0.5;
    for (let c = 0; c < 3; c++) png.data[i + c] = Math.round((a[c] + (b[c] - a[c]) * k) * (1 - sun * 0.6) + 255 * sun * 0.6);
    png.data[i + 3] = 255;
  }
  writeFileSync(new URL(`../examples/router/images/${name}.png`, import.meta.url), PNG.sync.write(png));
}
