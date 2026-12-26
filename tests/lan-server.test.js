import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createLanServer } from '../server/lan-server.js';
import { PROTOCOL_VERSION, parseMessage, serializeMessage, isHelloMessage, isCommandMessage } from '../server/protocol.js';
import { getMissionSizes } from '../src/games/avalon/engine.js';

const execFileAsync = promisify(execFile);

async function temporaryDirectory() {
  return mkdtemp(path.join(os.tmpdir(), 'moyu-lan-test-'));
}

async function startService(dataDir, options = {}) {
  const service = await createLanServer({ host: '127.0.0.1', port: 0, dataDir, ...options });
  const address = await service.listen();
  return { service, baseUrl: `http://127.0.0.1:${address.port}`, wsUrl: `ws://127.0.0.1:${address.port}/ws` };
}

async function requestJson(baseUrl, pathname, options = {}) {
  const headers = { host: new URL(baseUrl).host };
  const origin = options.origin === undefined ? new URL(baseUrl).origin : options.origin;
  if (origin) headers.origin = origin;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.capability) headers.authorization = `Bearer ${options.capability}`;
  const response = await fetch(new URL(pathname, baseUrl), {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { response, body: text ? JSON.parse(text) : null };
}

function createClient(url, capability, lastSeq = 0) {
  const socket = new WebSocket(url, { origin: new URL(url.replace(/^ws:/u, 'http:')).origin });
  const messages = [];
  const waiters = [];
  socket.on('message', (buffer) => {
    const message = JSON.parse(buffer.toString());
    messages.push(message);
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (waiter.predicate(message)) {
        waiters.splice(index, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
    }
  });
  const opened = new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  function send(message) { socket.send(serializeMessage(message)); }
  function waitFor(predicate, timeout = 3000) {
    const previous = messages.find(predicate);
    if (previous) return Promise.resolve(previous);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error('Timed out waiting for WebSocket message'));
      }, timeout);
      waiters.push(waiter);
    });
  }
  const ready = opened.then(() => {
    send({ type: 'hello', protocolVersion: PROTOCOL_VERSION, sessionCapability: capability, lastSeq });
    return waitFor((message) => message.type === 'welcome');
  });
  return { socket, messages, send, ready, waitFor };
}

async function closeService(service) { await service.close(); }

async function waitUntil(predicate) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('Condition did not become true before timeout');
}

function waitForLanProcess(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for LAN process. Output: ' + output));
    }, 5000);
    const onOutput = (chunk) => {
      output += chunk.toString();
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/u);
      if (!match) return;
      clearTimeout(timer);
      child.stdout.off('data', onOutput);
      resolve('http://127.0.0.1:' + match[1]);
    };
    child.stdout.on('data', onOutput);
    child.once('error', (failure) => {
      clearTimeout(timer);
      reject(failure);
    });
    child.once('exit', (code) => {
      if (code !== null && code !== 0) {
        clearTimeout(timer);
        reject(new Error('LAN process exited with ' + code + '. Output: ' + output));
      }
    });
  });
}

async function sendCommand(client, roomId, commandId, action, payload, expectedSeq) {
  client.send({ type: 'command', commandId, roomId, action, payload, expectedSeq });
  return client.waitFor((message) =>
    (message.type === 'ack' || message.type === 'error') && message.commandId === commandId);
}

test('wire protocol validates message shape and size', { timeout: 5000 }, () => {
  const hello = { type: 'hello', protocolVersion: PROTOCOL_VERSION, sessionCapability: 'x'.repeat(43), lastSeq: 0 };
  const command = { type: 'command', commandId: 'c1', roomId: 'room', action: 'events.since' };
  assert.equal(isHelloMessage(parseMessage(Buffer.from(serializeMessage(hello)))), true);
  assert.equal(isCommandMessage(command), true);
  assert.equal(isHelloMessage({ ...hello, protocolVersion: 0 }), false);
  assert.throws(() => parseMessage(Buffer.alloc(64 * 1024 + 1)), /message_too_large/u);
});

test('server entry serves static pages and REST on the same LAN port', { timeout: 10000 }, async (context) => {
  const dataDir = await temporaryDirectory();
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  await execFileAsync(process.execPath, ['scripts/build.mjs']);
  const child = spawn(process.execPath, ['server/index.js', '--host', '127.0.0.1', '--port', '0', '--data-dir', dataDir], {
    cwd: path.resolve('.'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  context.after(() => { if (!child.killed) child.kill('SIGTERM'); });
  const baseUrl = await waitForLanProcess(child);
  const page = await fetch(baseUrl + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Moyu Game Club/u);
  const created = await requestJson(baseUrl, '/api/rooms', {
    method: 'POST', body: { gameId: 'avalon', playerCount: 5, displayName: 'Host' },
  });
  assert.equal(created.response.status, 201);
  assert.equal(new URL(baseUrl).port, new URL(page.url).port);
});

test('default data directory starts without an explicit data-dir option', { timeout: 5000 }, async (context) => {
  const homeDirectory = await temporaryDirectory();
  context.after(() => rm(homeDirectory, { recursive: true, force: true }));
  const script = "import { createLanServer } from './server/lan-server.js'; const service = await createLanServer({host:'127.0.0.1',port:0}); await service.listen(); await service.close();";
  await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, USERPROFILE: homeDirectory, HOME: homeDirectory },
  });
});

async function activeGame(context) {
  const dataDir = await temporaryDirectory();
  const { service, baseUrl, wsUrl } = await startService(dataDir);
  const clients = [];
  context.after(async () => {
    for (const client of clients) client.socket.terminate();
    await service.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const created = await requestJson(baseUrl, '/api/rooms', {
    method: 'POST', body: { gameId: 'avalon', playerCount: 5, displayName: 'Host' },
  });
  const players = [created.body];
  for (let index = 1; index < 5; index += 1) {
    const joined = await requestJson(baseUrl, '/api/rooms/join', {
      method: 'POST', body: { roomCode: created.body.roomCode, displayName: 'Player ' + index },
    });
    players.push(joined.body);
  }
  for (const player of players) {
    const client = createClient(wsUrl, player.capability);
    clients.push(client);
    await client.ready;
  }
  const room = service.store.rooms.get(created.body.roomId);
  let commandNumber = 0;
  const command = async (playerId, action, payload = {}) => {
    const client = clients[players.findIndex((player) => player.playerId === playerId)];
    const response = await sendCommand(client, room.data.roomId, 'full-' + (++commandNumber), action, payload, room.data.seq);
    assert.equal(response.type, 'ack', JSON.stringify(response));
    return response;
  };
  for (const player of players) await command(player.playerId, 'room.ready', { ready: true });
  await command(players[0].playerId, 'room.start');
  while (room.data.game.phase === 'reveal') {
    await command(room.data.game.playerIds[room.data.game.revealIndex], 'game.acknowledgeRole');
  }
  const act = (action, payload) => {
    const game = room.data.game;
    const actorId = action === 'game.proposeTeam' ? game.playerIds[game.leaderIndex]
      : action === 'game.castTeamVote' ? game.playerIds[Object.keys(game.teamVotes).length]
      : action === 'game.castMissionVote' ? game.team.find((id) => !(id in game.missionVotes))
      : Object.entries(game.roles).find(([, role]) => role === 'assassin')[0];
    return command(actorId, action, payload);
  };
  return { room, act, command, clients, players, service, wsUrl };
}

async function playMission(session, succeeds) {
  const game = session.room.data.game;
  const size = getMissionSizes(game.playerIds.length)[game.quest - 1];
  const evilId = game.playerIds.find((id) => ['assassin', 'minion'].includes(game.roles[id]));
  const team = succeeds ? game.playerIds.slice(0, size) : [evilId, ...game.playerIds.filter((id) => id !== evilId)].slice(0, size);
  await session.act('game.proposeTeam', { teamPlayerIds: team });
  while (session.room.data.game.phase === 'team-vote') await session.act('game.castTeamVote', { approved: true });
  while (session.room.data.game.phase === 'mission') {
    const current = session.room.data.game;
    const actorId = current.team.find((id) => !(id in current.missionVotes));
    await session.act('game.castMissionVote', { succeeds: succeeds || !['assassin', 'minion'].includes(current.roles[actorId]) });
  }
}

test('LAN completes three successful missions and assassination', { timeout: 10000 }, async (context) => {
  const session = await activeGame(context);
  for (let index = 0; index < 3; index += 1) await playMission(session, true);
  assert.equal(session.room.data.game.phase, 'assassination');
  const targetId = Object.entries(session.room.data.game.roles).find(([, role]) => role === 'merlin')[0];
  await session.act('game.assassinate', { targetId });
  assert.equal(session.room.data.status, 'complete');
  assert.equal(session.room.data.game.winner, 'evil');
  assert.ok(session.room.data.completedAt);
});

test('LAN synchronizes five rejected teams to the complete room state', { timeout: 10000 }, async (context) => {
  const session = await activeGame(context);
  for (let proposal = 0; proposal < 5; proposal += 1) {
    await session.act('game.proposeTeam', { teamPlayerIds: session.room.data.game.playerIds.slice(0, 2) });
    while (session.room.data.game.phase === 'team-vote') await session.act('game.castTeamVote', { approved: false });
  }
  assert.equal(session.room.data.game.phase, 'complete');
  assert.equal(session.room.data.status, 'complete');
  assert.ok(session.room.data.completedAt);
});

test('LAN synchronizes three failed missions to the complete room state', { timeout: 10000 }, async (context) => {
  const session = await activeGame(context);
  for (let index = 0; index < 3; index += 1) await playMission(session, false);
  assert.equal(session.room.data.game.phase, 'complete');
  assert.equal(session.room.data.status, 'complete');
  assert.ok(session.room.data.completedAt);
});

test('WebSocket commands recheck the current capability after committed state replacement', { timeout: 10000 }, async (context) => {
  const session = await activeGame(context);
  const playerId = session.players[0].playerId;
  const player = session.room.data.players.find((entry) => entry.id === playerId);
  player.capabilityRevoked = true;
  const seq = session.room.data.seq;
  const result = await sendCommand(session.clients[0], session.room.data.roomId, 'revoked-player', 'events.since', { lastSeq: seq }, seq);
  assert.equal(result.type, 'error');
  assert.equal(result.code, 'auth_invalid');
  assert.equal(session.room.data.seq, seq);
});

test('queued REST close rechecks authorization before committing a later leave', { timeout: 10000 }, async (context) => {
  const dataDir = await temporaryDirectory();
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const { service, baseUrl } = await startService(dataDir);
  context.after(() => closeService(service));
  const created = await requestJson(baseUrl, '/api/rooms', {
    method: 'POST', body: { gameId: 'avalon', playerCount: 5, displayName: 'Host' },
  });
  const joined = await requestJson(baseUrl, '/api/rooms/join', {
    method: 'POST', body: { roomCode: created.body.roomCode, displayName: 'Player 2' },
  });
  const room = service.store.rooms.get(created.body.roomId);
  let release;
  room.queue = room.queue.then(() => new Promise((resolve) => { release = resolve; }));
  const closeRequest = requestJson(baseUrl, '/api/rooms/' + created.body.roomId + '/close', {
    method: 'POST', capability: created.body.capability,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const leaveRequest = requestJson(baseUrl, '/api/rooms/' + created.body.roomId + '/players/' + joined.body.playerId, {
    method: 'DELETE', capability: joined.body.capability,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  const [closed, left] = await Promise.all([closeRequest, leaveRequest]);
  assert.equal(closed.response.status, 204);
  assert.notEqual(left.response.status, 204);
  const actions = room.events.map((event) => event.action);
  assert.equal(actions.includes('room.leave'), false);
  assert.equal(actions.includes('room.kick'), false);
});

test('runtime grace expiry releases an unconnected lobby seat', { timeout: 5000 }, async (context) => {
  const dataDir = await temporaryDirectory();
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const { service, baseUrl } = await startService(dataDir, { disconnectGraceMs: 30, cleanupIntervalMs: 100 });
  context.after(() => closeService(service));
  const created = await requestJson(baseUrl, '/api/rooms', {
    method: 'POST', body: { gameId: 'avalon', playerCount: 5, displayName: 'Host' },
  });
  const joined = await requestJson(baseUrl, '/api/rooms/join', {
    method: 'POST', body: { roomCode: created.body.roomCode, displayName: 'Player 2' },
  });
  const room = service.store.rooms.get(created.body.roomId);
  await waitUntil(() => room.data.players.find((player) => player.id === joined.body.playerId).removed);
  assert.equal(room.data.players.find((player) => player.id === joined.body.playerId).capabilityRevoked, true);
  assert.equal(room.events.at(-1).action, 'player_grace_expired');
});

test('runtime room TTL tombstones and closes active player sockets', { timeout: 5000 }, async (context) => {
  const dataDir = await temporaryDirectory();
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const { service, baseUrl, wsUrl } = await startService(dataDir, { lobbyTtlMs: 40, cleanupIntervalMs: 30 });
  context.after(() => closeService(service));
  const created = await requestJson(baseUrl, '/api/rooms', {
    method: 'POST', body: { gameId: 'avalon', playerCount: 5, displayName: 'Host' },
  });
  const client = createClient(wsUrl, created.body.capability);
  await client.ready;
  const room = service.store.rooms.get(created.body.roomId);
  room.data.createdAt = new Date(Date.now() - 100).toISOString();
  await waitUntil(() => room.data.status === 'tombstone');
  const tombstoneEvent = room.events.find((event) => event.action === 'room_tombstone');
  assert.ok(tombstoneEvent);
  await client.waitFor((message) => message.type === 'kicked' && message.reason === 'session_expired');
  assert.equal(tombstoneEvent.stateAfter.tombstoneAt, room.data.tombstoneAt);
});

test('five-player room runs readiness, start, private roles, voting and reconnect', { timeout: 10000 }, async (context) => {
  const dataDir = await temporaryDirectory();
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const { service, baseUrl, wsUrl } = await startService(dataDir);
  context.after(() => closeService(service));

  const created = await requestJson(baseUrl, '/api/rooms', {
    method: 'POST', body: { gameId: 'avalon', playerCount: 5, displayName: 'Host' },
  });
  assert.equal(created.response.status, 201);
  const roomId = created.body.roomId;
  const players = [created.body];
  for (let index = 2; index <= 5; index += 1) {
    const joined = await requestJson(baseUrl, '/api/rooms/join', {
      method: 'POST', body: { roomCode: created.body.roomCode, displayName: `Player ${index}` },
    });
    assert.equal(joined.response.status, 201);
    players.push(joined.body);
  }
  assert.equal((await requestJson(baseUrl, `/api/rooms/${roomId}`)).body.players.length, 5);

  const clients = [];
  context.after(() => {
    for (const client of clients) {
      if (client.socket.readyState === WebSocket.CONNECTING || client.socket.readyState === WebSocket.OPEN) {
        client.socket.terminate();
      }
    }
  });
  for (const player of players) {
    const client = createClient(wsUrl, player.capability);
    clients.push(client);
    await client.ready;
  }
  const unauthenticated = new WebSocket(wsUrl, { origin: new URL(baseUrl).origin });
  context.after(() => unauthenticated.terminate());
  let preAuthMessage = false;
  unauthenticated.on('message', () => { preAuthMessage = true; });
  await new Promise((resolve, reject) => {
    unauthenticated.once('open', resolve);
    unauthenticated.once('error', reject);
  });
  unauthenticated.send(JSON.stringify({ type: 'hello', protocolVersion: PROTOCOL_VERSION, sessionCapability: 'invalid', lastSeq: 0 }));
  await new Promise((resolve) => unauthenticated.once('close', resolve));
  assert.equal(preAuthMessage, false);

  const wrongOrigin = new WebSocket(wsUrl, { origin: 'http://attacker.example' });
  await assert.rejects(new Promise((resolve, reject) => {
    wrongOrigin.once('open', resolve);
    wrongOrigin.once('error', reject);
  }));

  let snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
  const readyAck = await sendCommand(clients[0], roomId, 'ready-host', 'room.ready', { ready: true }, snapshot.seq);
  assert.equal(readyAck.type, 'ack');
  snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
  clients[0].send({ type: 'command', commandId: 'ready-host', roomId, action: 'room.ready', payload: { ready: true }, expectedSeq: 0 });
  const repeated = await clients[0].waitFor((message) => message.type === 'ack' &&
    message.commandId === 'ready-host' && message.duplicate === true);
  assert.equal(repeated.duplicate, true);
  assert.equal((await requestJson(baseUrl, `/api/rooms/${roomId}`)).body.seq, snapshot.seq);

  for (let index = 1; index < players.length; index += 1) {
    snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
    const result = await sendCommand(clients[index], roomId, `ready-${index}`, 'room.ready', { ready: true }, snapshot.seq);
    assert.equal(result.type, 'ack');
  }
  snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
  assert.ok(snapshot.players.every((player) => player.ready));
  assert.equal((await sendCommand(clients[0], roomId, 'start', 'room.start', {}, snapshot.seq)).type, 'ack');
  snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
  assert.equal(snapshot.status, 'active');
  assert.equal(snapshot.game.phase, 'reveal');
  assert.equal(Object.hasOwn(snapshot.game, 'roles'), false);
  for (let index = 0; index < clients.length; index += 1) {
    const privateMessage = clients[index].messages.findLast((message) =>
      message.type === 'private_projection' && message.projection.role);
    assert.ok(privateMessage);
    assert.equal(privateMessage.projection.playerId, players[index].playerId);
  }
  const log = await readFile(path.join(dataDir, roomId, 'events.jsonl'), 'utf8');
  assert.equal(log.includes(players[0].capability), false);

  for (let index = 0; index < 5; index += 1) {
    snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
    const actor = players.findIndex((player) => player.playerId === snapshot.game.currentPlayerId);
    assert.equal((await sendCommand(clients[actor], roomId, `reveal-${index}`, 'game.acknowledgeRole', {}, snapshot.seq)).type, 'ack');
  }
  snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
  assert.equal(snapshot.game.phase, 'team-selection');
  const leader = players.findIndex((player) => player.playerId === snapshot.game.currentPlayerId);
  const forbidden = await sendCommand(clients[1], roomId, 'wrong-leader', 'game.proposeTeam',
    { teamPlayerIds: players.slice(0, 2).map((player) => player.playerId) }, snapshot.seq);
  assert.equal(forbidden.type, 'error');
  assert.equal(forbidden.code, 'forbidden');
  assert.equal((await sendCommand(clients[leader], roomId, 'propose', 'game.proposeTeam',
    { teamPlayerIds: players.slice(0, 2).map((player) => player.playerId) }, snapshot.seq)).type, 'ack');
  snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
  assert.equal(snapshot.game.phase, 'team-vote');
  for (let index = 0; index < players.length; index += 1) {
    assert.equal((await sendCommand(clients[index], roomId, `vote-${index}`, 'game.castTeamVote',
      { approved: true }, snapshot.seq)).type, 'ack');
  }
  snapshot = (await requestJson(baseUrl, `/api/rooms/${roomId}`)).body;
  assert.equal(snapshot.game.phase, 'mission');

  const beforeReplay = clients[0].messages.length;
  const otherMessageCounts = clients.slice(1).map((client) => client.messages.length);
  const replayAck = await sendCommand(clients[0], roomId, 'events-since-gap', 'events.since',
    { lastSeq: players[0].seq }, snapshot.seq);
  assert.equal(replayAck.type, 'ack');
  assert.equal(replayAck.ok, true);
  assert.equal(replayAck.seq, snapshot.seq);
  assert.equal(replayAck.stateVersion, snapshot.stateVersion);
  const replay = clients[0].messages.slice(beforeReplay, clients[0].messages.length);
  const replayEvents = replay.filter((message) => message.type === 'event');
  const replayProjections = replay.filter((message) => message.type === 'private_projection');
  assert.deepEqual(replayEvents.map((message) => message.seq),
    Array.from({ length: snapshot.seq - players[0].seq }, (_, index) => players[0].seq + index + 1));
  assert.ok(replayProjections.length > 0);
  assert.ok(replayProjections.every((message) => message.projection.playerId === players[0].playerId));
  assert.equal(replay.at(-1).type, 'ack');
  assert.deepEqual(clients.slice(1).map((client) => client.messages.length), otherMessageCounts);
  assert.equal((await requestJson(baseUrl, `/api/rooms/${roomId}`)).body.seq, snapshot.seq);

  const roomState = service.store.rooms.get(roomId);
  roomState.events.splice(4, 1);
  const beforeFallback = clients[0].messages.length;
  const otherFallbackCounts = clients.slice(1).map((client) => client.messages.length);
  const fallbackAck = await sendCommand(clients[0], roomId, 'events-since-gap-fallback', 'events.since',
    { lastSeq: players[0].seq }, snapshot.seq);
  assert.equal(fallbackAck.type, 'ack');
  const fallback = clients[0].messages.slice(beforeFallback, clients[0].messages.length);
  assert.equal(fallback[0].type, 'snapshot');
  assert.equal(fallback[0].seq, snapshot.seq);
  assert.equal(fallback[0].privateProjection.playerId, players[0].playerId);
  assert.equal(fallback.some((message) => message.type === 'private_projection' &&
    message.projection.playerId !== players[0].playerId), false);
  assert.equal(fallback.at(-1).type, 'ack');
  assert.deepEqual(clients.slice(1).map((client) => client.messages.length), otherFallbackCounts);
  assert.equal((await requestJson(baseUrl, `/api/rooms/${roomId}`)).body.stateVersion, snapshot.stateVersion);

  const reconnectIndex = 2;
  clients[reconnectIndex].socket.close();
  await waitUntil(() => service.store.rooms.get(roomId).data.players
    .find((player) => player.id === players[reconnectIndex].playerId).online === false);
  const reconnect = createClient(wsUrl, players[reconnectIndex].capability, players[reconnectIndex].snapshot.seq);
  await reconnect.ready;
  const restored = await reconnect.waitFor((message) => message.type === 'snapshot' ||
    (message.type === 'private_projection' && message.projection.role));
  assert.ok(restored.privateProjection?.role || restored.projection?.role);

  for (const client of [...clients, reconnect]) {
    if (client.socket.readyState === WebSocket.OPEN) client.socket.close();
  }
});
