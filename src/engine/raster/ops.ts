// The drawing operations a recording context writes and the raster worker replays: a flat array of
// [opcode, argument count, ...arguments]. Opcodes index METHODS; SET writes the property PROPS[arg0].

export const METHODS = [
  'save', 'restore', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo',
  'ellipse', 'rect', 'roundRect', 'fill', 'stroke', 'clip', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText',
  'drawImage', 'setTransform', 'transform', 'translate', 'scale', 'rotate', 'resetTransform', 'setLineDash',
] as const;
export type Method = typeof METHODS[number];
export const OP: Record<Method, number> = Object.fromEntries(METHODS.map((m, i) => [m, i])) as Record<Method, number>;
/** Property write: [SET, 2, prop index, value]. */
export const SET = 100;

/** A group of operations that only draw in some rows: [ROWS, 3, first row, row after the last, length of the group]. A
 * surface that shows none of them skips it. */
export const ROWS = 101;

export const PROPS = [
  'fillStyle', 'strokeStyle', 'globalAlpha', 'globalCompositeOperation', 'filter', 'lineWidth', 'lineCap', 'lineJoin',
  'miterLimit', 'lineDashOffset', 'shadowBlur', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'font', 'textAlign',
  'textBaseline', 'direction', 'letterSpacing', 'wordSpacing', 'fontKerning', 'fontStretch', 'fontVariantCaps',
  'textRendering', 'imageSmoothingEnabled', 'imageSmoothingQuality',
] as const;
export type Prop = typeof PROPS[number];
export const PROP: Record<Prop, number> = Object.fromEntries(PROPS.map((p, i) => [p, i])) as Record<Prop, number>;

/** A path argument: its own operations ([name, ...args] each; 'd' is SVG path data, 'add' another path). */
export interface PathArg { p: unknown[][] }
/** A gradient style: kind, constructor arguments, colour stops. */
export interface GradArg { g: 'linear' | 'radial' | 'conic'; a: number[]; s: [number, string][] }
/** An image argument: a registered image (number), a layer recorded on first use ({L}), or one drawn earlier in the
 * same frame or the canvas being painted ({R}). */
/** (`keep`: it is drawn from more than once in the frame.) */
export interface LayerArg { L: number; keep?: boolean; w: number; h: number; o: CanvasRenderingContext2DSettings | undefined; ops: unknown[] }
export interface RefArg { R: number }

/** Messages to the worker. */
export interface FaceDesc { family: string; style: string; weight: string; stretch: string; range: string }
export interface Job {
  /** Surface id. */
  id: number;
  /** New bitmap size (clears it). */
  size?: [number, number];
  ops?: unknown[];
  /** For an overlay: copy rows of it into band canvases: [band surface id, y, height, new band width?]. */
  bands?: [number, number, number, number][];
  drop?: boolean;
  /** Fill all of it with a colour ('': clear it), so that it shows nothing old when it is used again. */
  clear?: string;
  /** Operations shared by several tiles: the surface shows the part `dy` device px down, and only its rows [from, to)
   * are drawn. */
  part?: [number, number, number];
  /** The operations redraw all of the surface: earlier frames' drawing into it need not be done. */
  whole?: boolean;
}
export interface FrameMsg {
  t: 'frame'; n: number;
  /** New surfaces: [id, kind, alpha, width, height]. */
  surf?: [number, SurfKind, boolean, number, number, (OffscreenCanvas | null)?][];
  imgs?: [number, ImageBitmap, boolean][];
  free?: number[];
  faces?: FaceDesc[];
  jobs: Job[];
}
/** What the worker does with a surface it drew: nothing (an overlay's off-screen buffer, copied into bands), or send
 * it to the page as a bitmap, keeping a copy to repaint parts of (a tile) or not (a band, always drawn whole). */
export const SurfKind = { Hidden: 0, Kept: 1, Whole: 2 } as const;
export type SurfKind = typeof SurfKind[keyof typeof SurfKind];
/** Drawn: the frames up to `n`, with the new pictures of the page's canvases. */
export interface AckMsg { t: 'ack'; n: number; at: number; bms: [number, ImageBitmap][] }
export interface InitMsg { t: 'init'; css: { text?: string; href?: string; base: string }[] }

export const unq = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, '$2');
/** Identifies a font face by its descriptors (as FontFace objects report them, in the page and in the worker). */
export const faceKey = (f: FaceDesc) =>
  [unq(f.family).toLowerCase(), f.style, f.weight, f.stretch, f.range.replace(/\s+/g, '').toUpperCase()].join('|');
