// Runs the API tests with each minor version of React that recanvas says it supports: `npm run test:react [version…]`.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const versions = process.argv.slice(2).length ? process.argv.slice(2) : ['19.0', '19.1', '19.2', '19.3'];
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', ...o });
const failed = [];
let port = 4190;
for (const v of versions) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'recanvas-react-'));
  let server;
  try {
    writeFileSync(path.join(dir, 'package.json'), '{ "private": true }');
    run('npm', ['install', '--no-audit', '--no-fund', '--loglevel', 'error', `react@~${v}.0`, `react-dom@~${v}.0`], { cwd: dir });
    const got = execFileSync(process.execPath, ['-p', 'require("react-dom/package.json").version'], { cwd: dir }).toString().trim();
    console.log(`\nReact ${got}`);
    const env = { ...process.env, RECANVAS_REACT: dir, RECANVAS_OUT: path.join(dir, 'dist'), RECANVAS_FEATURES_URL: `http://localhost:${++port}` };
    run('npx', ['vite', 'build', '-c', 'test/vite.config.ts', '--logLevel', 'error'], { env });
    server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', dir, '--port', String(port), '--strictPort', '--logLevel', 'error'], { cwd: dir, env, stdio: 'inherit' });
    for (let i = 0; i < 100; i++) { try { await fetch(env.RECANVAS_FEATURES_URL); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    run('npx', ['playwright', 'test', 'api', '--reporter', 'line'], { env });
  } catch (e) { failed.push(v); if (!e.status) console.error(e); } finally { server?.kill(); rmSync(dir, { recursive: true, force: true }); }
}
if (failed.length) { console.error(`Failed with React ${failed.join(', ')}`); process.exit(1); }
console.log(`\nPassed with React ${versions.join(', ')}`);
