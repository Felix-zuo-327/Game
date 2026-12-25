import test from 'node:test';
import assert from 'node:assert/strict';
import { gameCatalog, getGameById, groupGamesByCategory } from '../src/catalog.js';
import { createRegisteredGame, getGameAdapter, listGameEntries, registerGameAdapter } from '../src/game-registry.js';

test('catalog contains requested games and their implementation states', () => {
  assert.equal(gameCatalog.length, 6);
  assert.deepEqual(gameCatalog.map((game) => game.id), ['short-deck', 'bullfight', 'showdown', 'werewolf', 'avalon', 'monopoly']);
  assert.equal(getGameById('avalon').status, 'playable');
  assert.equal(getGameById('werewolf').minPlayers, 8);
  assert.equal(getGameById('werewolf').maxPlayers, 12);
  assert.equal(gameCatalog.filter((game) => game.status === 'playable').length, 1);
});

test('catalog groups games under the two requested categories', () => {
  assert.deepEqual(groupGamesByCategory().map((category) => [category.name, category.games.length]), [['牌类', 3], ['桌游', 3]]);
});

test('registers playable game adapters against the catalog', () => {
  assert.equal(getGameAdapter('avalon').version, 1);
  assert.equal(listGameEntries().find((game) => game.id === 'avalon').adapterRegistered, true);
  assert.equal(listGameEntries().filter((game) => game.adapterRegistered).length, 1);
  assert.throws(() => createRegisteredGame('werewolf', Array.from({ length: 8 }, (_, index) => ({ id: 'w' + index, name: 'Wolf ' + index }))));
  assert.throws(() => registerGameAdapter({ id: 'short-deck', version: 1, createGame() {} }), /启用/);
});

test('rejects incomplete adapter methods and invalid actions', () => {
  const baseAdapter = {
    id: 'avalon',
    version: 2,
    minPlayers: 5,
    maxPlayers: 10,
    createGame() {},
    getPublicState() {},
    getPlayerState() {},
    getCurrentPlayerId() {},
    getMissionSizes() {},
    actions: { start() {} },
  };

  for (const methodName of ['createGame', 'getPublicState', 'getPlayerState', 'getCurrentPlayerId', 'getMissionSizes']) {
    const incompleteAdapter = { ...baseAdapter };
    delete incompleteAdapter[methodName];
    assert.throws(() => registerGameAdapter(incompleteAdapter), /缺少必需方法/);
  }

  assert.throws(() => registerGameAdapter({ ...baseAdapter, actions: {} }), /actions/);
  assert.throws(() => registerGameAdapter({ ...baseAdapter, actions: [] }), /actions/);
  assert.throws(() => registerGameAdapter({ ...baseAdapter, actions: { start: null } }), /actions/);
  const throwingActions = { ...baseAdapter, actions: {} };
  Object.defineProperty(throwingActions.actions, 'start', { enumerable: true, get() { throw new Error('action getter'); } });
  assert.throws(() => registerGameAdapter(throwingActions), /actions/);
  const throwingMethod = { ...baseAdapter };
  Object.defineProperty(throwingMethod, 'getPlayerState', { get() { throw new Error('method getter'); } });
  assert.throws(() => registerGameAdapter(throwingMethod), /方法定义无法读取/);
  assert.throws(() => registerGameAdapter({ ...baseAdapter, minPlayers: 4 }), /人数范围/);
  assert.throws(() => registerGameAdapter({ ...baseAdapter, maxPlayers: 11 }), /人数范围/);
});

test('rejects non-array player lists with a clear registry error', () => {
  for (const players of [null, undefined, {}, 'players']) {
    assert.throws(() => createRegisteredGame('avalon', players), /玩家列表必须是数组/);
  }
});
