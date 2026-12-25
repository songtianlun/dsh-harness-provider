import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot';

test('plugin peers accept the supported Web Profile runtime', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.1.7-rc.2'), undefined);
});

test('plugin peers accept DSH 0.2.0-rc.1, rc.2, 0.2.1-rc.2 and 0.2.1-rc.3 and rc.5 but not untested releases', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.0-rc.1'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.0-rc.2'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.1-rc.2'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.1-rc.3'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.1-rc.5'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.1'), undefined);
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.2.0-rc.3'));
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.2.1-alpha.1'));
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.2.1-rc.1'));
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.2.1-rc.4'));
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.2.1-rc.6'));
});

test('plugin peers accept DSH 0.2.2-rc.2, rc.3 and rc.5 but reject the untested rc.4', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.2'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.3'), undefined);
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.4'));
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.5'), undefined);
});

test('plugin peers accept DSH 0.3.0-rc.1 through rc.5 and 0.4.0-alpha.1+ but reject the untested 0.3.0-rc.6', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.1'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.2'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.3'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.4'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.5'), undefined);
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.6'));
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.4.0-alpha.1'), undefined);
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.4.0'), undefined);
});

test('plugin peers include the Cordis and Schemastery versions bundled with DSH 0.2.2-rc.5', async () => {
  const { peerDependencies } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(peerDependencies['@deepseek-ai/cordis'].split(' || ').includes('4.1.0'));
  assert.ok(peerDependencies['@deepseek-ai/schemastery'].split(' || ').includes('3.19.0'));
});

test('plugin peers include the Cordis and Schemastery versions bundled with DSH 0.3.0-rc.1 and rc.2', async () => {
  const { peerDependencies } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(peerDependencies['@deepseek-ai/cordis'].split(' || ').includes('4.2.0'));
  assert.ok(peerDependencies['@deepseek-ai/schemastery'].split(' || ').includes('3.20.0'));
});

test('plugin peers include the Cordis and Schemastery versions bundled with DSH 0.3.0-rc.4', async () => {
  const { peerDependencies } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(peerDependencies['@deepseek-ai/cordis'].split(' || ').includes('4.2.1'));
  assert.ok(peerDependencies['@deepseek-ai/schemastery'].split(' || ').includes('3.20.1'));
});

// DSH routes a linked plugin's imports to its own packages only for names the plugin declares as peers.
test('every DSH package the host entry imports is a declared peer', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const entry = await readFile(new URL('../dist/dsh.js', import.meta.url), 'utf8');
  const imported = new Set([...entry.matchAll(/^import [^;]*?from ?"(@deepseek-ai\/[^"/]+)[^"]*"/gm)].map(match => match[1]));
  assert.ok(imported.size > 0);
  assert.deepEqual([...imported].filter(name => !(name in manifest.peerDependencies)), []);
});
