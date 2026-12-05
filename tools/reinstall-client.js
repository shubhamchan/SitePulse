/**
 * Clean reinstall of the web app's packages (client/node_modules and client/package-lock.json are removed first).
 * Use it after changing client/package.json, or when Windows blocks a file inside client/node_modules
 * ("An Application Control policy has blocked this file").
 *   npm run reinstall:client
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const client = path.join(__dirname, '..', 'client');
for (const p of ['node_modules', 'package-lock.json']) {
  const full = path.join(client, p);
  if (!fs.existsSync(full)) continue;
  process.stdout.write(`Removing client/${p} … `);
  try {
    fs.rmSync(full, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    console.log('done');
  } catch (e) {
    console.log('failed');
    console.error(`\nCould not remove ${full}: ${e.message}\nClose "npm run dev" and VS Code terminals that use the folder, or pause OneDrive sync, then try again.`);
    process.exit(1);
  }
}
console.log('Installing client packages (no native binaries: Rollup and esbuild run as WebAssembly) …');
const r = spawnSync('npm', ['install'], { cwd: client, stdio: 'inherit', shell: process.platform === 'win32' });
if (r.status !== 0) process.exit(r.status || 1);
console.log('\nDone. Start the app with: npm run dev');
