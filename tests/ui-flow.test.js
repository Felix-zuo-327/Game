import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { groupGamesByCategory } from '../src/catalog.js';
import { createRegisteredGame, getGameAdapter, listGameEntries } from '../src/game-registry.js';
import { createGame, getMissionSizes } from '../src/games/avalon/engine.js';

class MockWebSocket {
  static OPEN = 1;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.OPEN;
    this.listeners = new Map();
    this.sent = [];
    MockWebSocket.instances.push(this);
  }

  addEventListener(name, callback) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(callback);
    this.listeners.set(name, listeners);
  }

  emit(name, event = {}) {
    for (const callback of this.listeners.get(name) ?? []) callback(event);
  }

  send(message) { this.sent.push(JSON.parse(message)); }
  close() { this.readyState = 3; this.emit('close'); }
}

function createTestApp() {
  return {
    innerHTML: '',
    listeners: new Map(),
    addEventListener(name, callback) {
      this.listeners.set(name, callback);
    },
  };
}

async function loadMainForTest(app) {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const formValues = new Map();
  const storageValues = new Map();
  const fetchState = { calls: [], response: null };
  const runnable = source
    .replace("import { groupGamesByCategory } from './catalog.js';", '')
    .replace("import { createRegisteredGame, getGameAdapter, listGameEntries } from './game-registry.js';", '')
    .replace("import { getMissionSizes } from './games/avalon/engine.js';", '')
    .replace(/\nrender\(\);\s*void restoreLanSession\(\);\s*$/, '\nglobalThis.testState = state;\nglobalThis.testApi = { startLanSession, handleLanMessage, runAction, sendLanCommand };\nrender();');
  const context = vm.createContext({
    document: { querySelector(selector) { return selector === '#app' ? app : null; } },
    window: { scrollTo() {} },
    groupGamesByCategory,
    getMissionSizes,
    createRegisteredGame,
    getGameAdapter,
    listGameEntries,
    WebSocket: MockWebSocket,
    URL,
    location: { origin: 'http://192.168.1.8:4173' },
    sessionStorage: {
      setItem(key, value) { storageValues.set(key, value); },
      getItem(key) { return storageValues.get(key) ?? null; },
      removeItem(key) { storageValues.delete(key); },
    },
    fetch: async (...args) => {
      fetchState.calls.push(args);
      return fetchState.response ?? { ok: true, status: 200, async json() { return {}; } };
    },
    setTimeout() { return 1; },
    clearTimeout() {},
    FormData: class FormValues {
      get(key) {
        if (formValues.has(key)) return formValues.get(key);
        if (key === 'count') return '5';
        if (key.startsWith('player-')) return 'Player ' + (Number(key.slice(7)) + 1);
        return null;
      }
    },
  });
  context.formValues = formValues;
  context.storageValues = storageValues;
  context.fetchState = fetchState;
  vm.runInContext(runnable, context);
  return context;
}

function click(app, action, values = {}) {
  app.listeners.get('click')({
    target: {
      closest() { return { dataset: { action, ...values }, disabled: false }; },
    },
  });
}

test('screen and button flow can complete one full local Avalon game', async () => {
  const app = createTestApp();
  const context = await loadMainForTest(app);

  assert.match(app.innerHTML, /MOYU GAME CLUB/);
  click(app, 'open-game');
  app.listeners.get('submit')({ target: { id: 'player-form' }, preventDefault() {} });
  assert.match(app.innerHTML, /PASS THE DEVICE/);

  for (let player = 0; player < 5; player += 1) {
    click(app, 'reveal-role');
    click(app, 'acknowledge-role');
  }
  assert.equal(context.testState.game.phase, 'team-selection');

  for (let quest = 1; quest <= 3; quest += 1) {
    const teamSize = [2, 3, 2, 3, 3][quest - 1];
    for (const player of context.testState.game.playerIds.slice(0, teamSize)) click(app, 'toggle-player', { playerId: player });
    click(app, 'propose-team');
    for (let vote = 0; vote < 5; vote += 1) click(app, 'team-vote', { approve: 'true' });
    while (context.testState.game.phase === 'mission') click(app, 'mission-vote', { succeeds: 'true' });
  }
  assert.match(app.innerHTML, /THE FINAL MOVE/);

  const view = context.testState.adapter.getPublicState(context.testState.game);
  const target = view.players.find((player) => player.id !== view.currentPlayerId);
  click(app, 'assassinate', { playerId: target.id });
  assert.match(app.innerHTML, /THE GAME IS OVER/);
  assert.match(app.innerHTML, /身份揭晓/);
});

test('active table exit asks for confirmation and cancellation preserves the current game', async () => {
  const app = createTestApp();
  const context = await loadMainForTest(app);
  context.testState.game = createGame(Array.from({ length: 5 }, (_, index) => ({ id: 'p' + (index + 1), name: 'Player ' + (index + 1) })), () => 0);
  context.testState.adapter = getGameAdapter('avalon');
  context.testState.players = context.testState.game.playerIds.map((id) => ({ id, name: context.testState.game.players[id] }));
  context.testState.screen = 'play';
  context.testState.error = '';
  for (const playerId of context.testState.game.playerIds) {
    context.testState.adapter.actions.acknowledgeRole(context.testState.game, playerId);
  }
  context.testState.selectedTeam = new Set(['p1']);
  const activeGame = context.testState.game;

  click(app, 'request-exit');
  assert.equal(context.testState.confirmingExit, true);
  assert.match(app.innerHTML, /role="alertdialog"/);
  assert.match(app.innerHTML, /退出当前对局？/);

  click(app, 'cancel-exit');
  assert.equal(context.testState.confirmingExit, false);
  assert.equal(context.testState.game, activeGame);
  assert.equal(context.testState.screen, 'play');
  assert.equal(context.testState.game.phase, 'team-selection');
  assert.equal(context.testState.selectedTeam.has('p1'), true);
  assert.doesNotMatch(app.innerHTML, /role="alertdialog"/);

  click(app, 'request-exit');
  click(app, 'confirm-exit');
  assert.equal(context.testState.screen, 'home');
  assert.equal(context.testState.game, null);
  assert.match(app.innerHTML, /今天玩点/);
});

test('LAN create and join use returned player IDs and send lobby commands over WebSocket', async () => {
  MockWebSocket.instances.length = 0;
  const app = createTestApp();
  const context = await loadMainForTest(app);
  const room = {
    roomId: 'server-room-id', roomCode: '123456', gameId: 'avalon', gameVersion: 1,
    targetPlayerCount: 2, status: 'lobby', hostPlayerId: 'host-id', seq: 1, stateVersion: 1,
    players: [{ id: 'host-id', name: 'Same Name', ready: false, online: true }], game: null,
  };
  context.testApi.startLanSession({ roomId: room.roomId, roomCode: room.roomCode, playerId: 'host-id', seq: room.seq, snapshot: room }, 'x'.repeat(43), true);
  const socket = MockWebSocket.instances.at(-1);
  socket.emit('open');
  assert.equal(socket.sent[0].type, 'hello');
  socket.emit('message', { data: JSON.stringify({ type: 'welcome', roomId: room.roomId, playerId: 'host-id', seq: 1 }) });
  socket.emit('message', { data: JSON.stringify({ type: 'snapshot', seq: 1, publicState: room, privateProjection: { playerId: 'host-id', role: null } }) });
  assert.equal(context.testState.lan.playerId, 'host-id');
  assert.match(app.innerHTML, /123456/);
  assert.ok([...context.storageValues.values()].some((value) => value.includes('x'.repeat(43))));
  click(app, 'lan-ready', { ready: 'true' });
  assert.equal(socket.sent.at(-1).action, 'room.ready');
  assert.deepEqual(socket.sent.at(-1).payload, { ready: true });
  click(app, 'lan-start');
  assert.equal(socket.sent.at(-1).action, 'room.start');

  const submitApp = createTestApp();
  const submitContext = await loadMainForTest(submitApp);
  click(submitApp, 'open-lan-create');
  submitContext.formValues.set('displayName', '同名玩家');
  submitContext.formValues.set('playerCount', '5');
  submitContext.fetchState.response = { ok: true, status: 201, async json() { return { roomId: room.roomId, roomCode: room.roomCode, playerId: 'server-host-id', capability: 'a'.repeat(43), seq: 1, snapshot: room, wsPath: '/ws' }; } };
  submitApp.listeners.get('submit')({ target: { id: 'lan-form' }, preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(submitContext.fetchState.calls[0][0], '/api/rooms');
  assert.deepEqual(JSON.parse(submitContext.fetchState.calls[0][1].body), { gameId: 'avalon', playerCount: 5, displayName: '同名玩家' });
  assert.equal(submitContext.testState.lan.playerId, 'server-host-id');

  const joinApp = createTestApp();
  const joinContext = await loadMainForTest(joinApp);
  const joinedRoom = { ...room, players: [...room.players, { id: 'joined-player-id', name: 'Same Name', ready: false, online: true }] };
  joinContext.testApi.startLanSession({ roomId: room.roomId, roomCode: room.roomCode, playerId: 'joined-player-id', seq: 2, snapshot: joinedRoom }, 'y'.repeat(43), false);
  assert.equal(joinContext.testState.lan.playerId, 'joined-player-id');
  assert.equal(joinContext.testState.lan.isHost, false);
  const joinSocket = MockWebSocket.instances.at(-1);
  joinSocket.emit('open');
  joinSocket.emit('message', { data: JSON.stringify({ type: 'welcome', roomId: room.roomId, playerId: 'joined-player-id', seq: 2 }) });
  joinSocket.emit('message', { data: JSON.stringify({ type: 'snapshot', seq: 2, publicState: joinedRoom, privateProjection: { playerId: 'joined-player-id', role: null } }) });
  click(joinApp, 'lan-ready', { ready: 'true' });
  assert.equal(joinSocket.sent.at(-1).action, 'room.ready');

  const joinFormApp = createTestApp();
  const joinFormContext = await loadMainForTest(joinFormApp);
  click(joinFormApp, 'open-lan-join');
  joinFormContext.formValues.set('displayName', '同名玩家');
  joinFormContext.formValues.set('roomCode', '123456');
  joinFormContext.fetchState.response = { ok: true, status: 201, async json() { return { roomId: room.roomId, playerId: 'server-join-id', capability: 'b'.repeat(43), seq: 2, snapshot: joinedRoom, wsPath: '/ws' }; } };
  joinFormApp.listeners.get('submit')({ target: { id: 'lan-form' }, preventDefault() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(joinFormContext.fetchState.calls[0][0], '/api/rooms/join');
  assert.deepEqual(JSON.parse(joinFormContext.fetchState.calls[0][1].body), { roomCode: '123456', displayName: '同名玩家' });
  assert.equal(joinFormContext.testState.lan.playerId, 'server-join-id');
});

test('LAN host closes a lobby room only after acknowledgement and clears its stored capability', async () => {
  MockWebSocket.instances.length = 0;
  const app = createTestApp();
  const context = await loadMainForTest(app);
  const room = {
    roomId: 'close-room-id', roomCode: '123456', gameId: 'avalon', targetPlayerCount: 5,
    status: 'lobby', hostPlayerId: 'host-id', seq: 1, stateVersion: 1,
    players: [{ id: 'host-id', name: 'Host', ready: false, online: true }], game: null,
  };
  context.testApi.startLanSession({ roomId: room.roomId, roomCode: room.roomCode, playerId: 'host-id', seq: 1, snapshot: room }, 'q'.repeat(43), true);
  const socket = MockWebSocket.instances.at(-1);
  socket.emit('open');
  socket.emit('message', { data: JSON.stringify({ type: 'welcome', roomId: room.roomId, playerId: 'host-id', seq: 1 }) });
  socket.emit('message', { data: JSON.stringify({ type: 'snapshot', seq: 1, publicState: room, privateProjection: { playerId: 'host-id', role: null } }) });
  click(app, 'request-exit');
  assert.match(app.innerHTML, /退出会关闭整个房间/);
  click(app, 'confirm-exit');
  const command = socket.sent.at(-1);
  assert.equal(command.action, 'room.close');
  assert.ok([...context.storageValues.values()].some((value) => value.includes('q'.repeat(43))));
  socket.emit('message', { data: JSON.stringify({ type: 'ack', commandId: command.commandId, ok: true }) });
  assert.equal(context.testState.lan, null);
  assert.equal(context.testState.screen, 'lan-closed');
  assert.match(app.innerHTML, /这个房间已/);
  assert.equal(context.storageValues.size, 0);
});

test('LAN game follows public events, hides other private projections, and keeps authority in server commands', async () => {
  MockWebSocket.instances.length = 0;
  const app = createTestApp();
  const context = await loadMainForTest(app);
  const players = Array.from({ length: 5 }, (_, index) => ({ id: index === 0 ? 'my-id' : 'other-id-' + index, name: index === 0 ? 'Me' : 'Other ' + index }));
  const room = {
    roomId: 'game-room-id', roomCode: '654321', gameId: 'avalon', gameVersion: 1,
    targetPlayerCount: 5, status: 'lobby', hostPlayerId: 'my-id', seq: 1, stateVersion: 1,
    players: players.map((player) => ({ ...player, ready: true, online: true })), game: null,
  };
  context.testApi.startLanSession({ roomId: room.roomId, roomCode: room.roomCode, playerId: 'my-id', seq: 1, snapshot: room }, 'z'.repeat(43), true);
  const socket = MockWebSocket.instances.at(-1);
  socket.emit('open');
  socket.emit('message', { data: JSON.stringify({ type: 'welcome', roomId: room.roomId, playerId: 'my-id', seq: 1 }) });
  const game = { phase: 'reveal', players, quest: 1, questResults: [], leaderId: 'my-id', team: [], currentPlayerId: 'my-id', teamVotesRemaining: 0, missionVotesRemaining: 0, consecutiveRejections: 0, lastOutcome: null, winner: null, assassinTarget: null };
  const activeRoom = { ...room, status: 'active', seq: 2, game };
  socket.emit('message', { data: JSON.stringify({ type: 'event', roomId: room.roomId, seq: 2, publicState: activeRoom }) });
  assert.match(app.innerHTML, /YOUR PRIVATE ROLE/);
  socket.emit('message', { data: JSON.stringify({ type: 'private_projection', seq: 2, projection: { playerId: 'other-id', role: { name: '刺客', information: 'secret' } } }) });
  assert.equal(context.testState.lan.privateProjection, null);
  assert.doesNotMatch(app.innerHTML, /刺客|secret/);
  socket.emit('message', { data: JSON.stringify({ type: 'private_projection', seq: 2, projection: { playerId: 'my-id', role: { name: '梅林', side: 'good', label: '亚瑟阵营', information: '私有线索' } } }) });
  click(app, 'reveal-role');
  assert.match(app.innerHTML, /梅林/);
  click(app, 'acknowledge-role');
  assert.equal(socket.sent.at(-1).action, 'game.acknowledgeRole');
  assert.equal(context.testState.game, null);
  assert.equal(context.testState.adapter, null);
  const selection = { ...game, phase: 'team-selection', currentPlayerId: 'my-id' };
  socket.emit('message', { data: JSON.stringify({ type: 'event', roomId: room.roomId, seq: 3, publicState: { ...activeRoom, seq: 3, game: selection } }) });
  click(app, 'toggle-player', { playerId: 'my-id' });
  click(app, 'toggle-player', { playerId: 'other-id-1' });
  click(app, 'propose-team');
  assert.equal(socket.sent.at(-1).action, 'game.proposeTeam');
  assert.deepEqual(socket.sent.at(-1).payload.teamPlayerIds, ['my-id', 'other-id-1']);
});

test('LAN complete state keeps public role recap while non-current players cannot select or vote', async () => {
  MockWebSocket.instances.length = 0;
  const app = createTestApp();
  const context = await loadMainForTest(app);
  const players = Array.from({ length: 5 }, (_, index) => ({ id: 'player-' + index, name: 'Player ' + index }));
  const lobby = {
    roomId: 'complete-room-id', roomCode: '112233', gameId: 'avalon', gameVersion: 1,
    targetPlayerCount: 5, status: 'lobby', hostPlayerId: players[0].id, seq: 1, stateVersion: 1,
    players: players.map((player) => ({ ...player, ready: true, online: true })), game: null,
  };
  context.testApi.startLanSession({ roomId: lobby.roomId, roomCode: lobby.roomCode, playerId: players[0].id, seq: 1, snapshot: lobby }, 'r'.repeat(43), true);
  const socket = MockWebSocket.instances.at(-1);
  socket.emit('open');
  socket.emit('message', { data: JSON.stringify({ type: 'welcome', roomId: lobby.roomId, playerId: players[0].id, seq: 1 }) });
  const activeGame = { phase: 'team-selection', players, quest: 1, questResults: [], leaderId: players[1].id, team: [], currentPlayerId: players[1].id, teamVotesRemaining: 0, missionVotesRemaining: 0, consecutiveRejections: 0, lastOutcome: null, winner: null, assassinTarget: null };
  socket.emit('message', { data: JSON.stringify({ type: 'event', roomId: lobby.roomId, seq: 2, publicState: { ...lobby, status: 'active', seq: 2, stateVersion: 2, game: activeGame } }) });
  const beforeSelection = context.testState.lan.seq;
  click(app, 'toggle-player', { playerId: players[0].id });
  assert.equal(context.testState.selectedTeam.size, 0);
  assert.equal(context.testState.lan.seq, beforeSelection);
  assert.equal(socket.sent.some((message) => message.action === 'game.proposeTeam'), false);

  const completeGame = { ...activeGame, phase: 'complete', currentPlayerId: null, winner: 'good', questResults: [{ quest: 1, success: true }, { quest: 2, success: true }, { quest: 3, success: true }], roles: { [players[0].id]: 'merlin', [players[1].id]: 'loyal', [players[2].id]: 'loyal', [players[3].id]: 'assassin', [players[4].id]: 'minion' } };
  socket.emit('message', { data: JSON.stringify({ type: 'event', roomId: lobby.roomId, seq: 3, publicState: { ...lobby, status: 'complete', seq: 3, stateVersion: 3, game: completeGame } }) });
  assert.match(app.innerHTML, /THE GAME IS OVER/);
  assert.match(app.innerHTML, /梅林/);
  assert.match(app.innerHTML, /忠臣/);
  assert.match(app.innerHTML, /刺客/);
  assert.match(app.innerHTML, /爪牙/);
  assert.equal(context.testState.lan.publicGame.roles[players[0].id], 'merlin');
});

test('LAN session handles storage denial and expired credentials without retry loops', async () => {
  MockWebSocket.instances.length = 0;
  const app = createTestApp();
  const context = await loadMainForTest(app);
  context.sessionStorage = {
    setItem() { throw new Error('storage denied'); },
    getItem() { return null; },
    removeItem() {},
  };
  const room = {
    roomId: 'expired-room-id', roomCode: '445566', gameId: 'avalon', gameVersion: 1,
    targetPlayerCount: 5, status: 'lobby', hostPlayerId: 'host-id', seq: 1, stateVersion: 1,
    players: [{ id: 'host-id', name: 'Host', ready: false, online: true }], game: null,
  };
  context.testApi.startLanSession({ roomId: room.roomId, roomCode: room.roomCode, playerId: 'host-id', seq: 1, snapshot: room }, 's'.repeat(43), true);
  assert.equal(context.testState.lan.sessionSaved, false);
  assert.match(app.innerHTML, /未允许保存会话/);
  const socket = MockWebSocket.instances.at(-1);
  socket.emit('message', { data: JSON.stringify({ type: 'error', code: 'auth_invalid' }) });
  assert.equal(context.testState.lan, null);
  assert.equal(context.testState.screen, 'lan-closed');
  assert.match(app.innerHTML, /会话已失效或过期/);
});
