import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLanServer } from '../server/lan-server.js';

async function temporaryDirectory() {
  return mkdtemp(path.join(os.tmpdir(), 'moyu-recovery-test-'));
}

async function startService(dataDir, ready = true) {
  const service = await createLanServer({ host: '127.0.0.1', port: 0, dataDir, ready });
  const address = await service.listen();
  return { service, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function postRoom(baseUrl) {
  const response = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { origin: baseUrl, host: new URL(baseUrl).host, 'content-type': 'application/json' },
    body: JSON.stringify({ gameId: 'avalon', playerCount: 5, displayName: 'Host' }),
  });
  return { response, body: await response.json() };
}

test('readiness and paused-room errors use retry responses', { timeout: 5000 }, async (context) => {
  const dataDir = await temporaryDirectory();
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const { service, baseUrl } = await startService(dataDir, false);
  context.after(() => service.close());
  const unavailable = await postRoom(baseUrl);
  assert.equal(unavailable.response.status, 503);
  assert.deepEqual(unavailable.body, { error: { code: 'host_unavailable' } });
  assert.equal(unavailable.response.headers.get('retry-after'), '2');
  await service.setReady(true);
  const created = await postRoom(baseUrl);
  const room = service.store.rooms.get(created.body.roomId);
  room.paused = true;
  const pausedResponse = await fetch(`${baseUrl}/api/rooms/${created.body.roomId}/close`, {
    method: 'POST',
    headers: { origin: baseUrl, host: new URL(baseUrl).host, authorization: `Bearer ${created.body.capability}` },
  });
  assert.equal(pausedResponse.status, 503);
  assert.deepEqual(await pausedResponse.json(), { error: { code: 'room_paused' } });
  assert.equal(pausedResponse.headers.get('retry-after'), '5');
});

test('corrupt JSONL is quarantined and a tombstone persists across restart', { timeout: 5000 }, async (context) => {
  const dataDir = await temporaryDirectory();
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const first = await startService(dataDir);
  const created = await postRoom(first.baseUrl);
  await first.service.close();
  const roomDirectory = path.join(dataDir, created.body.roomId);
  await writeFile(path.join(roomDirectory, 'events.jsonl'), '{ invalid record\n');
  const recovered = await startService(dataDir);
  assert.equal(recovered.service.store.rooms.get(created.body.roomId).data.status, 'tombstone');
  const names = await readdir(roomDirectory);
  assert.ok(names.some((name) => name.startsWith('events.quarantine.')));
  assert.ok(names.includes('room_recovery.log'));
  assert.match(await readFile(path.join(roomDirectory, 'room_recovery.audit.log'), 'utf8'), /quarantine/u);
  await recovered.service.close();
  const restarted = await startService(dataDir);
  assert.equal(restarted.service.store.rooms.get(created.body.roomId).data.status, 'tombstone');
  await restarted.service.close();
});
