// A small XPath 1.0 evaluator over the renderer's node tree (document.evaluate for the canvas document).
// Supports location paths with the common axes, name/node()/text()/* tests, and predicates made of
// positions, last(), @attr, comparisons, and/or/not(), contains(), starts-with(), normalize-space(),
// string(), text(), position() and count(). Anything else throws a SyntaxError, as a browser would for
// an invalid expression.

import { CNode, CElement, ELEMENT_NODE, TEXT_NODE } from './dom';

type Tok = { t: string; v: string };
const AXES = new Set(['child', 'parent', 'self', 'ancestor', 'ancestor-or-self', 'descendant', 'descendant-or-self', 'following-sibling', 'preceding-sibling', 'following', 'preceding', 'attribute']);

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:(\/\/|\/|\.\.|\.|::|\(|\)|\[|\]|@|,|\||!=|<=|>=|=|<|>|\*)|("[^"]*"|'[^']*')|(\d+(?:\.\d+)?)|([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?))/y;
  let i = 0;
  while (i < src.length) {
    if (/^\s*$/.test(src.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new SyntaxError(`Failed to execute 'evaluate': The string '${src}' is not a valid XPath expression.`);
    if (m[1]) out.push({ t: m[1], v: m[1] });
    else if (m[2]) out.push({ t: 'str', v: m[2].slice(1, -1) });
    else if (m[3]) out.push({ t: 'num', v: m[3] });
    else out.push({ t: 'name', v: m[4] });
    i = re.lastIndex;
  }
  return out;
}

type Val = CNode[] | string | number | boolean;
type Ctx = { node: CNode; pos: number; size: number };
type Expr = (c: Ctx) => Val;

function str(v: Val): string {
  if (Array.isArray(v)) return v.length ? strOf(v[0]) : '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  return String(v);
}
function strOf(n: CNode): string { return (n as unknown as { textContent: string }).textContent ?? ''; }
function num(v: Val): number { return typeof v === 'number' ? v : typeof v === 'boolean' ? +v : Number(str(v).trim() || NaN); }
function bool(v: Val): boolean { return Array.isArray(v) ? v.length > 0 : typeof v === 'number' ? v !== 0 && !Number.isNaN(v) : typeof v === 'string' ? v.length > 0 : v; }

class AttrNode { owner: CElement; name: string; value: string; nodeType = 2; constructor(owner: CElement, name: string, value: string) { this.owner = owner; this.name = name; this.value = value; } get textContent() { return this.value; } }

function docOrder(nodes: CNode[]): CNode[] {
  const uniq = [...new Set(nodes)];
  if (uniq.length < 2) return uniq;
  const order = new Map<CNode, number>();
  let root: CNode = uniq[0];
  while (root.parentNode) root = root.parentNode as CNode;
  let i = 0;
  const walk = (n: CNode) => { order.set(n, i++); for (const c of n.childNodes) walk(c); };
  walk(root);
  return uniq.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

function axis(n: CNode, ax: string): CNode[] {
  const out: CNode[] = [];
  const desc = (x: CNode) => { for (const c of x.childNodes) { out.push(c); desc(c); } };
  switch (ax) {
    case 'child': return [...n.childNodes];
    case 'parent': return n.parentNode ? [n.parentNode as CNode] : [];
    case 'self': return [n];
    case 'ancestor': for (let p = n.parentNode as CNode | null; p; p = p.parentNode as CNode | null) out.push(p); return out;
    case 'ancestor-or-self': for (let p: CNode | null = n; p; p = p.parentNode as CNode | null) out.push(p); return out;
    case 'descendant': desc(n); return out;
    case 'descendant-or-self': out.push(n); desc(n); return out;
    case 'following-sibling': { const p = n.parentNode; if (!p) return out; const s = p.childNodes; return s.slice(s.indexOf(n) + 1); }
    case 'preceding-sibling': { const p = n.parentNode; if (!p) return out; const s = p.childNodes; return s.slice(0, s.indexOf(n)).reverse(); }
    case 'following': for (let x: CNode | null = n; x; x = x.parentNode as CNode | null) { const p = x.parentNode; if (!p) break; for (const s of p.childNodes.slice(p.childNodes.indexOf(x) + 1)) { out.push(s); desc(s); } } return out;
    case 'preceding': { const all: CNode[] = []; let root: CNode = n; while (root.parentNode) root = root.parentNode as CNode; const anc = new Set(axis(n, 'ancestor')); const walk = (x: CNode): boolean => { if (x === n) return true; if (!anc.has(x)) all.push(x); for (const c of x.childNodes) if (walk(c)) return true; return false; }; walk(root); return all.reverse(); }
    case 'attribute': { if (n.nodeType !== ELEMENT_NODE) return out; const e = n as CElement; return e.getAttributeNames().map(a => new AttrNode(e, a, e.getAttribute(a) ?? '') as unknown as CNode); }
  }
  return out;
}
const REVERSE = new Set(['ancestor', 'ancestor-or-self', 'preceding-sibling', 'preceding']);

class Parser {
  i = 0; toks: Tok[]; src: string;
  constructor(toks: Tok[], src: string) { this.toks = toks; this.src = src; }
  peek(o = 0) { return this.toks[this.i + o]; }
  eat(t?: string): Tok { const k = this.toks[this.i]; if (!k || (t && k.t !== t)) this.fail(); this.i++; return k; }
  fail(): never { throw new SyntaxError(`Failed to execute 'evaluate': The string '${this.src}' is not a valid XPath expression.`); }
  is(t: string) { return this.peek()?.t === t; }

  parse(): Expr { const e = this.or(); if (this.i < this.toks.length) this.fail(); return e; }
  or(): Expr { let l = this.and(); while (this.peek()?.t === 'name' && this.peek().v === 'or') { this.i++; const a = l, b = this.and(); l = c => bool(a(c)) || bool(b(c)); } return l; }
  and(): Expr { let l = this.cmp(); while (this.peek()?.t === 'name' && this.peek().v === 'and') { this.i++; const a = l, b = this.cmp(); l = c => bool(a(c)) && bool(b(c)); } return l; }
  cmp(): Expr {
    let l = this.union();
    while (['=', '!=', '<', '>', '<=', '>='].includes(this.peek()?.t)) {
      const op = this.eat().t; const a = l, b = this.union();
      l = c => compare(a(c), b(c), op);
    }
    return l;
  }
  union(): Expr {
    let l = this.path();
    while (this.is('|')) { this.i++; const a = l, b = this.path(); l = c => docOrder([...(a(c) as CNode[]), ...(b(c) as CNode[])]); }
    return l;
  }
  primary(): Expr | null {
    const k = this.peek();
    if (!k) return null;
    if (k.t === 'str') { this.i++; return () => k.v; }
    if (k.t === 'num') { this.i++; const n = Number(k.v); return () => n; }
    if (k.t === '(') { this.i++; const e = this.or(); this.eat(')'); return e; }
    if (k.t === 'name' && this.peek(1)?.t === '(' && !['node', 'text', 'comment', 'processing-instruction'].includes(k.v)) {
      this.i += 2;
      const args: Expr[] = [];
      if (!this.is(')')) { args.push(this.or()); while (this.is(',')) { this.i++; args.push(this.or()); } }
      this.eat(')');
      return fn(k.v, args, this);
    }
    return null;
  }
  path(): Expr {
    const prim = this.primary();
    if (prim) {
      if (!this.is('/') && !this.is('//')) return prim;
      const steps = this.steps();
      return c => runSteps(prim(c) as CNode[], steps);
    }
    if (this.is('/') || this.is('//')) {
      const steps = this.steps(true);
      return c => { let r: CNode = c.node; while (r.parentNode) r = r.parentNode as CNode; return runSteps([r], steps); };
    }
    const steps = this.steps(false, true);
    return c => runSteps([c.node], steps);
  }
  steps(absolute = false, first = false): Step[] {
    const out: Step[] = [];
    if (first) out.push(this.step());
    while (this.is('/') || this.is('//')) {
      const sep = this.eat().t;
      if (sep === '//') out.push({ axis: 'descendant-or-self', test: () => true, preds: [] });
      if (absolute && out.length === 0 && sep === '/' && (!this.peek() || ['|', ')', ']', ','].includes(this.peek().t))) return out;
      out.push(this.step());
    }
    return out;
  }
  step(): Step {
    if (this.is('.')) { this.i++; return { axis: 'self', test: () => true, preds: [] }; }
    if (this.is('..')) { this.i++; return { axis: 'parent', test: () => true, preds: [] }; }
    let ax = 'child';
    if (this.is('@')) { this.i++; ax = 'attribute'; }
    else if (this.peek()?.t === 'name' && this.peek(1)?.t === '::') { ax = this.eat().v; this.eat('::'); if (!AXES.has(ax)) this.fail(); }
    let test: (n: CNode) => boolean;
    const k = this.eat();
    if (k.t === '*') test = n => ax === 'attribute' ? true : n.nodeType === ELEMENT_NODE;
    else if (k.t === 'name' && this.is('(')) {
      this.eat('('); this.eat(')');
      if (k.v === 'node') test = () => true;
      else if (k.v === 'text') test = n => n.nodeType === TEXT_NODE;
      else if (k.v === 'comment') test = n => n.nodeType === 8;
      else this.fail();
    } else if (k.t === 'name') {
      const name = k.v.toLowerCase();
      test = ax === 'attribute' ? n => (n as unknown as AttrNode).name === name : n => n.nodeType === ELEMENT_NODE && (n as CElement).localName.toLowerCase() === name;
    } else this.fail();
    const preds: Expr[] = [];
    while (this.is('[')) { this.i++; preds.push(this.or()); this.eat(']'); }
    return { axis: ax, test, preds };
  }
}
interface Step { axis: string; test: (n: CNode) => boolean; preds: Expr[] }

function runSteps(start: CNode[], steps: Step[]): CNode[] {
  let cur = start;
  for (const s of steps) {
    const next: CNode[] = [];
    for (const n of cur) {
      let cand = axis(n, s.axis).filter(s.test);
      for (const p of s.preds) {
        const size = cand.length;
        cand = cand.filter((node, i) => { const v = p({ node, pos: i + 1, size }); return typeof v === 'number' ? v === i + 1 : bool(v); });
      }
      if (REVERSE.has(s.axis)) cand.reverse();
      next.push(...cand);
    }
    cur = docOrder(next);
  }
  return cur;
}

function compare(a: Val, b: Val, op: string): boolean {
  const test = (x: string | number | boolean, y: string | number | boolean): boolean => {
    if (op === '=' || op === '!=') {
      let eq: boolean;
      if (typeof x === 'boolean' || typeof y === 'boolean') eq = bool(x) === bool(y);
      else if (typeof x === 'number' || typeof y === 'number') eq = num(x) === num(y);
      else eq = x === y;
      return op === '=' ? eq : !eq;
    }
    const nx = num(x), ny = num(y);
    return op === '<' ? nx < ny : op === '>' ? nx > ny : op === '<=' ? nx <= ny : nx >= ny;
  };
  const vals = (v: Val): (string | number | boolean)[] => Array.isArray(v) ? v.map(strOf) : [v];
  for (const x of vals(a)) for (const y of vals(b)) if (test(x, y)) return true;
  return false;
}

function fn(name: string, args: Expr[], p: Parser): Expr {
  const a = (c: Ctx, i: number) => args[i](c);
  switch (name) {
    case 'last': return c => c.size;
    case 'position': return c => c.pos;
    case 'count': return c => (a(c, 0) as CNode[]).length;
    case 'not': return c => !bool(a(c, 0));
    case 'true': return () => true;
    case 'false': return () => false;
    case 'string': return c => args.length ? str(a(c, 0)) : strOf(c.node);
    case 'number': return c => num(args.length ? a(c, 0) : strOf(c.node));
    case 'boolean': return c => bool(a(c, 0));
    case 'concat': return c => args.map((_, i) => str(a(c, i))).join('');
    case 'contains': return c => str(a(c, 0)).includes(str(a(c, 1)));
    case 'starts-with': return c => str(a(c, 0)).startsWith(str(a(c, 1)));
    case 'string-length': return c => (args.length ? str(a(c, 0)) : strOf(c.node)).length;
    case 'normalize-space': return c => (args.length ? str(a(c, 0)) : strOf(c.node)).replace(/[ \t\r\n]+/g, ' ').trim();
    case 'translate': return c => { const s = str(a(c, 0)), f = str(a(c, 1)), t = str(a(c, 2)); let o = ''; for (const ch of s) { const k = f.indexOf(ch); o += k < 0 ? ch : (t[k] ?? ''); } return o; };
    case 'local-name': case 'name': return c => { const n = args.length ? (a(c, 0) as CNode[])[0] : c.node; return n && n.nodeType === ELEMENT_NODE ? (n as CElement).localName : n instanceof AttrNode ? n.name : ''; };
  }
  return p.fail();
}

const ORDERED_NODE_ITERATOR_TYPE = 5, ORDERED_NODE_SNAPSHOT_TYPE = 7, FIRST_ORDERED_NODE_TYPE = 9, ANY_TYPE = 0, NUMBER_TYPE = 1, STRING_TYPE = 2, BOOLEAN_TYPE = 3;

/** document.evaluate for the renderer's tree. */
export function evaluateXPath(expr: string, context: CNode, _resolver: unknown, type = ANY_TYPE) {
  const e = new Parser(lex(expr), expr).parse();
  const v = e({ node: context, pos: 1, size: 1 });
  const nodes = Array.isArray(v) ? v.filter(n => !(n instanceof AttrNode)) : [];
  let idx = 0;
  const resultType = type === ANY_TYPE ? (Array.isArray(v) ? 4 : typeof v === 'number' ? NUMBER_TYPE : typeof v === 'string' ? STRING_TYPE : BOOLEAN_TYPE) : type;
  return {
    resultType,
    get numberValue() { return num(v); },
    get stringValue() { return str(v); },
    get booleanValue() { return bool(v); },
    get singleNodeValue() { return nodes[0] ?? null; },
    get snapshotLength() { return nodes.length; },
    snapshotItem(i: number) { return nodes[i] ?? null; },
    iterateNext() { return nodes[idx++] ?? null; },
    invalidIteratorState: false,
  };
}
void ORDERED_NODE_ITERATOR_TYPE; void ORDERED_NODE_SNAPSHOT_TYPE; void FIRST_ORDERED_NODE_TYPE;
