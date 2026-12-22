// Reading SVG path data: its bounding box, and its corners with the directions of the lines that meet there.

/** Path data as absolute M, L, C and Z segments (arcs and quadratic curves become cubic ones). */
export type Seg = ['M', number, number] | ['L', number, number] | ['C', number, number, number, number, number, number] | ['Z'];

export function segments(d: string): Seg[] {
  const out: Seg[] = [];
  const re = /([a-zA-Z])|([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/gi;
  const toks: (string | number)[] = [];
  let cmdNow = '';
  // (the two flags of an arc may be written without spaces)
  let arc = 0;
  for (let i = 0; i < d.length;) {
    const c = d[i];
    if (/[\s,]/.test(c)) { i++; continue; }
    if (/a/i.test(cmdNow) && (arc % 7 === 3 || arc % 7 === 4) && /[01]/.test(c)) { toks.push(Number(c)); arc++; i++; continue; }
    re.lastIndex = i;
    const m = re.exec(d);
    if (!m || m.index !== i) break;
    if (m[1]) { cmdNow = m[1]; arc = 0; toks.push(m[1]); } else { toks.push(Number(m[2])); arc++; }
    i += m[0].length;
  }
  let x = 0, y = 0, sx = 0, sy = 0, cmd = '', qx = 0, qy = 0, prev = '';
  let i = 0;
  const n = () => { const v = toks[i++]; return typeof v === 'number' ? v : NaN; };
  while (i < toks.length) {
    if (typeof toks[i] === 'string') cmd = toks[i++] as string;
    else if (!cmd || /z/i.test(cmd)) break;
    const rel = cmd === cmd.toLowerCase(), ox = rel ? x : 0, oy = rel ? y : 0, C = cmd.toUpperCase();
    if (C === 'Z') { out.push(['Z']); x = sx; y = sy; prev = C; continue; }
    if (C === 'M') { x = ox + n(); y = oy + n(); if (Number.isNaN(x + y)) break; sx = x; sy = y; out.push(['M', x, y]); cmd = rel ? 'l' : 'L'; prev = C; continue; }
    if (C === 'L') { x = ox + n(); y = oy + n(); out.push(['L', x, y]); }
    else if (C === 'H') { x = ox + n(); out.push(['L', x, y]); }
    else if (C === 'V') { y = oy + n(); out.push(['L', x, y]); }
    else if (C === 'C' || C === 'S') {
      const a = C === 'C' ? ox + n() : /[CS]/.test(prev) ? 2 * x - qx : x, b = C === 'C' ? oy + n() : /[CS]/.test(prev) ? 2 * y - qy : y;
      qx = ox + n(); qy = oy + n(); x = ox + n(); y = oy + n(); out.push(['C', a, b, qx, qy, x, y]);
    } else if (C === 'Q' || C === 'T') {
      const a = C === 'Q' ? ox + n() : /[QT]/.test(prev) ? 2 * x - qx : x, b = C === 'Q' ? oy + n() : /[QT]/.test(prev) ? 2 * y - qy : y, x0 = x, y0 = y;
      qx = a; qy = b; x = ox + n(); y = oy + n();
      out.push(['C', x0 + (a - x0) * 2 / 3, y0 + (b - y0) * 2 / 3, x + (a - x) * 2 / 3, y + (b - y) * 2 / 3, x, y]);
    } else if (C === 'A') {
      const rx = n(), ry = n(), rot = n(), large = n(), sweep = n(), x0 = x, y0 = y; x = ox + n(); y = oy + n();
      arcTo(out, x0, y0, rx, ry, rot, !!large, !!sweep, x, y);
    } else break;
    if (Number.isNaN(x + y)) { out.pop(); break; }
    prev = C;
  }
  return out;
}

function arcTo(out: Seg[], x0: number, y0: number, rx: number, ry: number, rot: number, large: boolean, sweep: boolean, x: number, y: number) {
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry || (x === x0 && y === y0)) { out.push(['L', x, y]); return; }
  const f = rot * Math.PI / 180, c = Math.cos(f), s = Math.sin(f), dx = (x0 - x) / 2, dy = (y0 - y) / 2, p = c * dx + s * dy, q = -s * dx + c * dy;
  const over = (p * p) / (rx * rx) + (q * q) / (ry * ry);
  if (over > 1) { rx *= Math.sqrt(over); ry *= Math.sqrt(over); }
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * q * q - ry * ry * p * p) / (rx * rx * q * q + ry * ry * p * p)));
  const u = (k * rx * q) / ry, v = (-k * ry * p) / rx, cx = c * u - s * v + (x0 + x) / 2, cy = s * u + c * v + (y0 + y) / 2;
  const a0 = Math.atan2((q - v) / ry, (p - u) / rx);
  let da = Math.atan2((-q - v) / ry, (-p - u) / rx) - a0;
  if (sweep && da < 0) da += 2 * Math.PI; else if (!sweep && da > 0) da -= 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 2) - 1e-9)), t = (4 / 3) * Math.tan(da / n / 4);
  const at = (a: number, b: number) => [cx + c * rx * a - s * ry * b, cy + s * rx * a + c * ry * b];
  for (let i = 0; i < n; i++) {
    const a = a0 + (da * i) / n, b = a0 + (da * (i + 1)) / n;
    const p1 = at(Math.cos(a) - t * Math.sin(a), Math.sin(a) + t * Math.cos(a)), p2 = at(Math.cos(b) + t * Math.sin(b), Math.sin(b) - t * Math.cos(b)), e = i === n - 1 ? [x, y] : at(Math.cos(b), Math.sin(b));
    out.push(['C', p1[0], p1[1], p2[0], p2[1], e[0], e[1]]);
  }
}

const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
export function pathBox(d: string): { x: number; y: number; w: number; h: number } {
  let b = boxes.get(d);
  if (b) return b;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, x = 0, y = 0;
  const add = (a: number, c: number) => { x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, c); y1 = Math.max(y1, c); };
  for (const s of segments(d)) {
    if (s[0] === 'Z') continue;
    if (s[0] === 'C') {
      add(x, y); add(s[5], s[6]);
      // where the curve turns back
      for (const [p0, p1, p2, p3] of [[x, s[1], s[3], s[5]], [y, s[2], s[4], s[6]]]) {
        const a = -p0 + 3 * p1 - 3 * p2 + p3, h = p0 - 2 * p1 + p2, c = p1 - p0, r = Math.sqrt(Math.max(0, h * h - a * c));
        for (const t of Math.abs(a) < 1e-9 ? [-c / (2 * h)] : [(-h + r) / a, (-h - r) / a]) {
          if (!(t > 0 && t < 1)) continue;
          const u = 1 - t, at = (q: number[]) => u * u * u * q[0] + 3 * u * u * t * q[1] + 3 * u * t * t * q[2] + t * t * t * q[3];
          add(at([x, s[1], s[3], s[5]]), at([y, s[2], s[4], s[6]]));
        }
      }
      x = s[5]; y = s[6];
    } else { x = s[1]; y = s[2]; add(x, y); }
  }
  b = x0 <= x1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
  if (boxes.size > 5000) boxes.clear();
  boxes.set(d, b);
  return b;
}

/** A corner of a path, and the directions (radians) of the line that arrives and the one that leaves. */
export interface Vertex { x: number; y: number; in: number | null; out: number | null }
export function vertices(d: string): Vertex[] {
  const out: Vertex[] = [];
  let x = 0, y = 0, sx = 0, sy = 0;
  const go = (nx: number, ny: number, a: number, b: number) => { if (out.length) out[out.length - 1].out = a; out.push({ x: nx, y: ny, in: b, out: null }); };
  for (const s of segments(d)) {
    if (s[0] === 'M') { out.push({ x: s[1], y: s[2], in: null, out: null }); x = sx = s[1]; y = sy = s[2]; }
    else if (s[0] === 'L') { const a = Math.atan2(s[2] - y, s[1] - x); go(s[1], s[2], a, a); x = s[1]; y = s[2]; }
    else if (s[0] === 'Z') { const a = Math.atan2(sy - y, sx - x); go(sx, sy, a, a); x = sx; y = sy; }
    else {
      const dir = (ps: [number, number][]) => { for (const [a, b] of ps) if (Math.hypot(a, b) > 1e-9) return Math.atan2(b, a); return 0; };
      go(s[5], s[6], dir([[s[1] - x, s[2] - y], [s[3] - x, s[4] - y], [s[5] - x, s[6] - y]]), dir([[s[5] - s[3], s[6] - s[4]], [s[5] - s[1], s[6] - s[2]], [s[5] - x, s[6] - y]]));
      x = s[5]; y = s[6];
    }
  }
  return out;
}
