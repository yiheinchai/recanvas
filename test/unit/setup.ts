// Node has no canvas: modules that make one while loading get a stand-in that refuses every colour given to it by name.
(globalThis as unknown as Record<string, unknown>).OffscreenCanvas = class { getContext() { let v = '#000000'; return { get fillStyle() { return v; }, set fillStyle(c: string) { if (/^#[0-9a-f]{6}$/.test(c)) v = c; } }; } };
