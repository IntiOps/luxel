import { spawnSync } from 'node:child_process';
const t = (args) => { const xs = []; for (let i = 0; i < 15; i++) { const a = performance.now(); spawnSync(process.execPath, args, { env: {} }); xs.push(performance.now() - a); } xs.sort((x, y) => x - y); return `${xs[7].toFixed(1)} ms median, ${xs[0].toFixed(1)}–${xs[14].toFixed(1)}`; };
console.log('plain child, empty script     :', t(['-e', '']));
console.log('confined child, empty script  :', t(['--permission', '-e', '']));
