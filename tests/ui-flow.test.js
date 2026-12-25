import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { groupGamesByCategory } from '../src/catalog.js';
import { createRegisteredGame, getGameAdapter, listGameEntries } from '../src/game-registry.js';
import { createGame, getMissionSizes } from '../src/games/avalon/engine.js';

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
  const runnable = source
    .replace("import { groupGamesByCategory } from './catalog.js';", '')
    .replace("import { createRegisteredGame, getGameAdapter, listGameEntries } from './game-registry.js';", '')
    .replace(/\nrender\(\);\s*$/, '\nglobalThis.testState = state;\nrender();');
  const context = vm.createContext({
    document: { querySelector(selector) { return selector === '#app' ? app : null; } },
    window: { scrollTo() {} },
    groupGamesByCategory,
    getMissionSizes,
    createRegisteredGame,
    getGameAdapter,
    listGameEntries,
    FormData: class FormValues {
      get(key) {
        if (key === 'count') return '5';
        if (key.startsWith('player-')) return 'Player ' + (Number(key.slice(7)) + 1);
        return null;
      }
    },
  });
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
