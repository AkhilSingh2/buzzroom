// Builds the static, single-device demo into _site/ (GitHub Pages).
// The real server.js runs in the browser against in-memory shims; the regular
// `npm start` server never serves any of this.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '_site');
const shim = (name) => path.join(root, 'demo/shims', name);

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), out, { recursive: true });
for (const page of ['admin.html', 'host.html', 'audience.html']) fs.rmSync(path.join(out, page), { force: true });

const rewriteHtml = (html) => html
  .replace(/<script src="\/socket\.io\/socket\.io\.js"><\/script>/g, '<script src="./demo/client.js"></script>')
  .replace(/(href|src)="\/(css|js|vendor|media)\//g, '$1="./$2/')
  .replace(/"three": "\/vendor\//g, '"three": "./vendor/');
for (const page of ['display.html', 'player.html']) {
  const file = path.join(out, page);
  fs.writeFileSync(file, rewriteHtml(fs.readFileSync(file, 'utf8')));
}
const stage = path.join(out, 'js/stage3d.js');
fs.writeFileSync(stage, fs.readFileSync(stage, 'utf8')
  .replace(/from '\/vendor\//g, "from '../vendor/")
  .replace(/`\/models\//g, '`./models/'));

fs.mkdirSync(path.join(out, 'demo'), { recursive: true });
fs.copyFileSync(path.join(root, 'demo/client.js'), path.join(out, 'demo/client.js'));
fs.copyFileSync(path.join(root, 'demo/index.html'), path.join(out, 'index.html'));

await build({
  entryPoints: [path.join(root, 'demo/host.js')],
  outfile: path.join(out, 'demo/host.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2020',
  minify: true,
  sourcemap: false,
  define: { __dirname: '"/app"' },
  banner: {
    js: 'window.process={env:{BUZZROOM_PLAYER_PIN:"2468",BUZZROOM_CATEGORY_INTRO_MS:"2600",PUBLIC_BASE_URL:""},argv:["demo","server.js","--fresh"],on(){},exit(){},uptime(){return performance.now()/1000}};'
  },
  alias: {
    express: shim('express.js'),
    http: shim('http.js'),
    'socket.io': shim('socket.io.js'),
    os: shim('os.js'),
    fs: shim('fs.js'),
    path: shim('path.js')
  },
  logLevel: 'warning'
});

fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log('demo built →', path.relative(root, out));
