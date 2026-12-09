import assert from 'node:assert/strict';
import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startDevelopmentHost } from '../../examples/bench/create-luxel-check.mjs';
import { ROOT, TEMPLATE } from '../helpers/template-app.mjs';

function scaffold(t) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel starter deploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, 'starter');
  execFileSync(process.execPath, [join(ROOT, 'packages/create-luxel/bin.mjs'), app], {
    env: { ...process.env, LUXEL_PACKAGES: '' },
    stdio: 'ignore',
  });
  return app;
}

function readConfig(file) {
  const path = join(TEMPLATE, 'deploy', file);
  assert.ok(existsSync(path), `the starter ships deploy/${file}`);
  return readFileSync(path, 'utf8').replace(/#[^\n]*/g, '');
}

function assertBodyLimit(size, bytesPerUnit) {
  const bytes = Number(size) * bytesPerUnit;
  // Owner rule (2026-12-07): the proxy's body limit is at or below the host's 16 KiB event limit.
  assert.ok(bytes >= 1024 && bytes <= 16 * 1024, `proxy body limit must be 1 KiB to 16 KiB (at or below the host), got ${bytes} bytes`);
}

function fakeGateway(app, source) {
  const gateway = join(app, 'node_modules', '@luxel-framework', 'gateway');
  const dist = join(gateway, 'dist', 'src');
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(gateway, 'package.json'), JSON.stringify({
    name: '@luxel-framework/gateway', type: 'module', exports: './dist/src/index.js',
    bin: { 'luxel-host': './dist/src/cli.js' },
  }));
  writeFileSync(join(dist, 'index.js'), 'throw new Error("the launcher must run the CLI");\n');
  const cli = join(dist, 'cli.js');
  writeFileSync(cli, source);
  return cli;
}

test('npm start passes production mode to the app-local luxel-host without a bin shim', (t) => {
  const app = scaffold(t);
  const cli = fakeGateway(app, `import { writeFileSync } from 'node:fs';
writeFileSync(process.env.LUXEL_TEST_HOST_REPORT, JSON.stringify({
  mode: process.env.LUXEL_ENV, args: process.argv.slice(2),
}));
`);

  const report = join(app, 'host-report.json');
  const env = { ...process.env, LUXEL_ENV: 'development', LUXEL_TEST_HOST_REPORT: report, npm_config_offline: 'true' };
  const options = { cwd: app, env, stdio: 'inherit', timeout: 10_000 };
  const observed = () => {
    const result = JSON.parse(readFileSync(report, 'utf8'));
    rmSync(report);
    return result;
  };
  execFileSync(process.execPath, [cli, 'luxel.config.json'], options);
  const control = observed();
  assert.deepEqual(control, { mode: 'development', args: ['luxel.config.json'] });
  execSync('npm --silent start', options);
  const started = observed();
  assert.deepEqual(started.args, control.args);
  assert.equal(started.mode, 'production');
  execSync('npm --silent start -- --check', options);
  assert.deepEqual(observed(), { mode: 'production', args: ['luxel.config.json', '--check'] });
});

test('the production launcher preserves a host exit code of 3', (t) => {
  const app = scaffold(t);
  fakeGateway(app, 'process.exit(3);\n');
  const { status, error } = spawnSync(process.execPath, ['scripts/start.mjs'], {
    cwd: app, stdio: 'inherit', timeout: 10_000,
  });
  assert.ifError(error);
  assert.equal(status, 3);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`the production launcher forwards ${signal} and reports a signal exit`, {
    skip: process.platform === 'win32' ? 'sending a signal from another process requires POSIX' : false,
    timeout: 10_000,
  }, async (t) => {
    const app = scaffold(t);
    fakeGateway(app, `
import { renameSync, writeFileSync } from 'node:fs';
process.once('${signal}', () => process.kill(process.pid, '${signal}'));
writeFileSync('host.pid.tmp', String(process.pid));
renameSync('host.pid.tmp', 'host.pid');
setInterval(() => {}, 1_000);
`);
    const timeout = AbortSignal.timeout(5_000);
    const watcher = watch(app, { signal: timeout });
    const ready = new Promise((resolve) => {
      watcher.on('change', (_, name) => {
        if (name === 'host.pid' && existsSync(join(app, name))) resolve(Number(readFileSync(join(app, name), 'utf8')));
      });
    });
    const launcher = spawn(process.execPath, ['scripts/start.mjs'], { cwd: app, stdio: 'inherit' });
    const closed = once(launcher, 'close', { signal: timeout });
    let pid;
    try {
      pid = await Promise.race([ready, closed.then(() => undefined)]);
      assert.ok(pid > 0, 'the host reported its PID');
      assert.ok(launcher.kill(signal));
      assert.deepEqual(await closed, [128 + constants.signals[signal], null]);
    } catch (error) {
      if (pid) {
        try { process.kill(pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      throw error;
    } finally {
      watcher.close();
      launcher.kill('SIGKILL');
    }
  });
}

test('H-CREATE starts the app-local host in development even with production inherited', async (t) => {
  const app = scaffold(t);
  fakeGateway(app, `import { writeFileSync } from 'node:fs';
writeFileSync('host-report.json', JSON.stringify({
  mode: process.env.LUXEL_ENV,
  args: process.argv.slice(2),
  port: process.env.PORT,
  key: process.env.LUXEL_VIEW_KEYS,
}));
`);
  const previous = process.env.LUXEL_ENV;
  process.env.LUXEL_ENV = 'production';
  let host;
  try {
    host = startDevelopmentHost(app, 4420);
  } finally {
    if (previous === undefined) delete process.env.LUXEL_ENV;
    else process.env.LUXEL_ENV = previous;
  }
  t.after(() => host.kill());
  assert.deepEqual(await once(host, 'close', { signal: AbortSignal.timeout(5_000) }), [0, null]);
  const { key, ...launch } = JSON.parse(readFileSync(join(app, 'host-report.json'), 'utf8'));
  assert.deepEqual(launch, { mode: 'development', args: ['luxel.config.json'], port: '4420' });
  assert.match(key, /^chk:[A-Za-z0-9+/]{43}=$/);
});

function assertCaddyBodyLimit(config) {
  assertBodyLimit(config.match(/\brequest_body\s*\{\s*\n\s*max_size\s+(\d+)KB\s*\n\s*\}/)?.[1], 1000); // Caddy's KB is decimal.
}

test('the Caddy proxy limits request bodies and headers and uses default client address forwarding', () => {
  const config = readConfig('Caddyfile');
  assertCaddyBodyLimit(config);
  assert.throws(() => assertCaddyBodyLimit(config.replace(/\bmax_size\s+\d+KB/, '')), /proxy body limit/);
  assert.match(config, /^\s*\{\s*servers\s*\{\s*max_header_size\s+16KB\s*\}/);
  assert.match(config, /^\s*reverse_proxy\s+127\.0\.0\.1:8080\s*$/m);
  assert.doesNotMatch(config, /\bheader_up\s+\S*X-Forwarded-For\b/i);
});

function assertNginxBodyLimit(config) {
  assertBodyLimit(config.match(/\bclient_max_body_size\s+(\d+)k\s*;/i)?.[1], 1024); // nginx's k suffix is binary.
}

test('the nginx proxy limits request bodies and headers and reuses upstream HTTP/1.1 connections', () => {
  const config = readConfig('nginx.conf');
  assertNginxBodyLimit(config);
  assert.throws(() => assertNginxBodyLimit(config.replace(/\bclient_max_body_size\s+\d+k\s*;/i, '')), /proxy body limit/);
  assert.match(config, /\blarge_client_header_buffers\s+4\s+8k\s*;/);
  assert.match(config, /\bproxy_set_header\s+Host\s+\$http_host\s*;/);
  assert.match(config, /\bproxy_set_header\s+X-Forwarded-For\s+\$remote_addr\s*;/);
  assert.match(config, /\bproxy_set_header\s+X-Forwarded-Proto\s+\$scheme\s*;/);
  assert.match(config, /\bupstream\s+luxel_host\s*\{\s*server\s+127\.0\.0\.1:8080\s*;/);
  assert.match(config, /\bupstream\s+luxel_host\s*\{[^{}]*\bkeepalive\s+[1-9]\d*\s*;/);
  assert.match(config, /\bproxy_http_version\s+1\.1\s*;/);
  assert.match(config, /\bproxy_set_header\s+Connection\s+""\s*;/);
});

test('the nginx proxy keys the read limit per IPv4 address or IPv6 /64', () => {
  const config = readConfig('nginx.conf');
  assert.match(config, /\blimit_req_zone\s+\$luxel_read_key\s+zone=luxel_reads:\S+\s+rate=10r\/s\s*;/);
  assert.match(config, /\blisten\s+\[::\]:443\s+ssl\s*;/);
  const map = config.match(/\bmap\s+\$binary_remote_addr\s+\$luxel_read_key\s*\{([\s\S]*?)^\s*\}/m)?.[1];
  assert.ok(map, 'nginx maps the binary address to the read key');
  const fallback = map.match(/^\s*default\s+(\$\w+)\s*;/m)?.[1];
  assert.equal(fallback, '$binary_remote_addr');
  const rules = [...map.matchAll(/^\s*"~\(\?s\)([^"]+)"\s+\$(\w+)\s*;/gm)].map(([, pattern, capture]) => ({
    // The PCRE rules use a byte-wise dot and an absolute end anchor.
    regex: new RegExp(pattern.replace(/\\z$/, '(?![\\s\\S])'), 's'), capture,
  }));
  const key = (hex) => {
    const input = Buffer.from(hex, 'hex').toString('latin1');
    for (const { regex, capture } of rules) {
      const match = regex.exec(input);
      if (match) return Buffer.from(match.groups[capture], 'latin1').toString('hex');
    }
    return hex;
  };
  assert.equal(key('c0000201'), 'c0000201');
  assert.equal(key('00000000000000000000ffffc0000201'), 'c0000201');
  assert.equal(key('20010db80000000a0000000000000000'), '20010db80000000a');
  assert.equal(key('20010db80000000affffffffffff000a'), '20010db80000000a');
  assert.equal(key('20010db80000000b0000000000000000'), '20010db80000000b');
});

function assertNginxReadLimits(config) {
  assert.match(config, /\blimit_req_status\s+429\s*;/);
  const locations = new Map();
  const outsideLocations = config.replace(/^\s*location\s+(.+?)\s*\{([^{}]*)\}/gm, (_, path, body) => {
    locations.set(path, body);
    return '';
  });
  assert.doesNotMatch(outsideLocations, /\blimit_req\s/, 'nginx has no inherited read limit');
  for (const path of ['/', '^~ /_luxel/view/', '/_luxel/', '= /healthz', '= /favicon.ico']) {
    const location = locations.get(path);
    assert.ok(location, `nginx proxies ${path}`);
    assert.match(location, /\bproxy_pass\s+http:\/\/luxel_host\s*;/, path);
    if (path === '/' || path === '^~ /_luxel/view/') {
      assert.match(location, /\blimit_req\s+zone=luxel_reads\s+burst=20\s+nodelay\s*;/, `nginx limits ${path}`);
    } else {
      assert.doesNotMatch(location, /\blimit_req\s/, `nginx exempts ${path}`);
    }
  }
}

test('nginx limits page and view reads and exempts framework assets, events, health and the favicon', () => {
  const config = readConfig('nginx.conf');
  assertNginxReadLimits(config);
  assert.throws(() => assertNginxReadLimits(config.replaceAll(/\blimit_req\s+zone=luxel_reads[^;]*;/g, '')), /nginx limits/);
});

test('the proxy README identifies nginx.conf as a replacement for the main config', () => {
  const readme = readFileSync(join(TEMPLATE, 'deploy', 'README.md'), 'utf8');
  assert.match(readme, /complete `nginx\.conf`[\s\S]+replace[s]? (?:it|your|the) main/);
});

test('the proxy README says the Caddy example has no per-address read limit and what the host covers', () => {
  const readme = readFileSync(join(TEMPLATE, 'deploy', 'README.md'), 'utf8');
  assert.match(readme, /Core Caddy has no rate limiter, so the Caddy example leaves page fills and view-state reads without a per-address\nlimit at the proxy/);
  assert.match(readme, /some read routes are not limited \(see "Known limitations" in the production guide\)/);
  assert.match(readme, /use the nginx example or a Caddy rate-limit plugin/);
  assert.doesNotMatch(readme, /own per-address limits still apply/);
  assert.match(readme, /limit is fixed at 16 KiB in this release; never set the proxy above it/);
});

test('the proxy README explains the firewall and local trust requirements', () => {
  const readme = readFileSync(join(TEMPLATE, 'deploy', 'README.md'), 'utf8');
  assert.match(readme, /luxel-host` listens on every interface[\s\S]+firewall/);
  assert.match(readme, /`LUXEL_TRUST_PROXY=127\.0\.0\.1`[\s\S]+any local process can choose the client address/);
});

for (const guide of ['tooling', 'getting-started', 'getting-started.es', 'production']) {
  test(`the ${guide} guide documents the generated app's production start requirements`, () => {
    const doc = readFileSync(join(ROOT, 'docs', 'guide', `${guide}.md`), 'utf8');
    assert.match(doc, /npm run dev/);
    // F3: signing is a separate step (prepare in the build, sign with a CLI installed outside the app).
    assert.match(doc, /sign --prepare/);
    assert.doesNotMatch(doc, /npm run sign/);
    assert.match(doc, /`npm start`[^\n]*(?:production|producción)/);
    assert.match(doc, /LUXEL_HOSTS[\s\S]+LUXEL_PROVENANCE_KEYS[\s\S]+LUXEL_VIEW_KEYS/);
  });
}

test('create-luxel copies the deployment files into a fresh app offline', (t) => {
  const app = scaffold(t);
  const manifest = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'starter');
  for (const file of ['Caddyfile', 'nginx.conf', 'README.md']) {
    const path = join(app, 'deploy', file);
    assert.ok(existsSync(path), `the generated app contains deploy/${file}`);
    assert.deepEqual(readFileSync(path), readFileSync(join(TEMPLATE, 'deploy', file)));
  }
});

test('the launcher passes through NODE_OPTIONS and disables SIGUSR1 where Node supports it', (t) => {
  const app = scaffold(t);
  fakeGateway(app, `import { writeFileSync } from 'node:fs';
writeFileSync('host-node-options.json', JSON.stringify({ argv: process.execArgv, options: process.env.NODE_OPTIONS }));`);
  execFileSync(process.execPath, ['scripts/start.mjs'], {
    cwd: app, env: { ...process.env, NODE_OPTIONS: '--no-warnings' }, stdio: 'inherit', timeout: 10_000,
  });
  const result = JSON.parse(readFileSync(join(app, 'host-node-options.json'), 'utf8'));
  assert.equal(result.options, '--no-warnings');
  assert.deepEqual(result.argv, process.allowedNodeEnvironmentFlags.has('--disable-sigusr1') ? ['--disable-sigusr1'] : []);
});
