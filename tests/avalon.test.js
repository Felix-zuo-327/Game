import test from 'node:test';
import assert from 'node:assert/strict';
import { acknowledgeRole, assassinate, castMissionVote, castTeamVote, createGame, getCurrentPlayerId, getMissionSizes, getPrivateRole, getPublicState, proposeTeam } from '../src/games/avalon/engine.js';

function players(count = 5) {
  return Array.from({ length: count }, (_, index) => ({ id: 'p' + (index + 1), name: 'Player ' + (index + 1) }));
}

function fixedGame(count = 5, roleOrder = undefined) {
  let cursor = 0;
  const game = createGame(players(count), (max) => (cursor++) % max);
  const roles = roleOrder ?? ['merlin', 'assassin', ...Array(count - 3).fill('loyal'), 'minion'];
  game.roles = Object.fromEntries(players(count).map((player, index) => [player.id, roles[index]]));
  return game;
}

function revealAll(game) {
  while (game.phase === 'reveal') acknowledgeRole(game, getCurrentPlayerId(game));
}

function voteForTeam(game, team, approved = true) {
  proposeTeam(game, getCurrentPlayerId(game), team);
  for (let vote = 0; vote < game.playerIds.length; vote += 1) castTeamVote(game, getCurrentPlayerId(game), approved);
}

function finishMission(game, votes) {
  for (const [playerId, succeeds] of votes) castMissionVote(game, getCurrentPlayerId(game), succeeds);
}

test('defines mission sizes for five through ten players', () => {
  assert.deepEqual(getMissionSizes(5), [2, 3, 2, 3, 3]);
  assert.deepEqual(getMissionSizes(6), [2, 3, 4, 3, 4]);
  assert.deepEqual(getMissionSizes(7), [2, 3, 3, 4, 4]);
  for (const count of [8, 9, 10]) assert.deepEqual(getMissionSizes(count), [3, 4, 4, 5, 5]);
  assert.throws(() => createGame(players(4), () => 0));
});

test('normalizes player identifiers and rejects collisions after normalization', () => {
  const mixedIds = [
    { id: 1, name: 'Player 1' },
    { id: '1', name: 'Player 2' },
    { id: 'p3', name: 'Player 3' },
    { id: 'p4', name: 'Player 4' },
    { id: 'p5', name: 'Player 5' },
  ];
  assert.throws(() => createGame(mixedIds, () => 0), /规范化后不能重复/);

  const game = createGame(players(), () => 0);
  assert.deepEqual(game.playerIds, ['p1', 'p2', 'p3', 'p4', 'p5']);
  assert.equal(Object.keys(game.players).length, 5);
  assert.equal(Object.keys(game.roles).length, 5);
  assert.equal(Object.values(game.roles).includes(undefined), false);
});

test('rejects null, blank and malformed player identifiers', () => {
  for (const invalidId of [null, undefined, '', '   ', 'bad id', '__proto__', 'constructor', 'prototype']) {
    const roster = players();
    roster[0].id = invalidId;
    assert.throws(() => createGame(roster, () => 0), /玩家 ID/);
  }
});

test('rejects non-integer and out-of-range random values before creating roles', () => {
  for (const invalidValue of [-1, 999, Number.NaN, 0.5]) {
    let wasCalled = false;
    const randomInt = () => {
      wasCalled = true;
      return invalidValue;
    };
    assert.throws(() => createGame(players(), randomInt), /随机数函数必须返回/);
    assert.equal(wasCalled, true);
  }
});

test('assigns legal side counts and keeps hidden roles out of the public projection', () => {
  for (let count = 5; count <= 10; count += 1) {
    let cursor = 0;
    const game = createGame(players(count), (max) => (cursor++) % max);
    const evil = Object.values(game.roles).filter((role) => role === 'assassin' || role === 'minion').length;
    assert.equal(evil, count <= 6 ? 2 : count <= 9 ? 3 : 4);
    assert.equal(Object.values(game.roles).filter((role) => role === 'merlin').length, 1);
  }
  const game = fixedGame();
  assert.match(getPrivateRole(game, 'p1').information, /Player 2.*Player 5/);
  assert.match(getPrivateRole(game, 'p2').information, /Player 5/);
  assert.equal(getPublicState(game).roles, undefined);
});

test('rejects invalid team sizes, duplicates and commands from the wrong leader', () => {
  const game = fixedGame();
  revealAll(game);
  assert.throws(() => proposeTeam(game, 'p2', ['p1', 'p2']));
  assert.throws(() => proposeTeam(game, 'p1', ['p1']));
  assert.throws(() => proposeTeam(game, 'p1', ['p1', 'p1']));
});

test('keeps individual team votes private and rotates the leader after rejection', () => {
  const game = fixedGame();
  revealAll(game);
  proposeTeam(game, 'p1', ['p1', 'p2']);
  castTeamVote(game, 'p1', false);
  assert.equal(getPublicState(game).lastOutcome, null);
  for (const vote of [false, false, true, true]) castTeamVote(game, getCurrentPlayerId(game), vote);
  assert.equal(game.phase, 'team-selection');
  assert.equal(getCurrentPlayerId(game), 'p2');
});

test('five rejected proposals immediately win for evil', () => {
  const game = fixedGame();
  revealAll(game);
  for (let attempt = 0; attempt < 5; attempt += 1) voteForTeam(game, ['p1', 'p2'], false);
  assert.equal(game.phase, 'complete');
  assert.equal(game.winner, 'evil');
});

test('rejects good-side sabotage and requires two failures on quest four with seven players', () => {
  const game = fixedGame(7, ['merlin', 'assassin', 'loyal', 'loyal', 'loyal', 'minion', 'loyal']);
  revealAll(game);
  voteForTeam(game, ['p1', 'p3']);
  assert.throws(() => castMissionVote(game, getCurrentPlayerId(game), false));
  castMissionVote(game, getCurrentPlayerId(game), true);
  castMissionVote(game, getCurrentPlayerId(game), true);

  game.quest = 4;
  game.questResults = [{ quest: 1, success: true }, { quest: 2, success: true }, { quest: 3, success: false }];
  game.leaderIndex = 0;
  voteForTeam(game, ['p2', 'p3', 'p4', 'p5']);
  for (const vote of [false, true, true, true]) castMissionVote(game, getCurrentPlayerId(game), vote);
  assert.equal(game.phase, 'assassination');
  assert.equal(game.questResults.at(-1).success, true);
});

function getToAssassination() {
  const game = fixedGame();
  revealAll(game);
  for (let quest = 1; quest <= 3; quest += 1) {
    voteForTeam(game, game.playerIds.slice(0, getMissionSizes(5)[quest - 1]));
    while (game.phase === 'mission') castMissionVote(game, getCurrentPlayerId(game), true);
  }
  return game;
}

test('three successful missions enter assassination and resolve either winner', () => {
  const game = getToAssassination();
  const assassin = getCurrentPlayerId(game);
  const merlin = game.playerIds.find((playerId) => game.roles[playerId] === 'merlin');
  const other = game.playerIds.find((playerId) => playerId !== assassin && playerId !== merlin);
  assassinate(game, assassin, other);
  assert.equal(game.winner, 'good');
  assert.equal(Object.keys(getPublicState(game).roles).length, 5);

  const secondGame = getToAssassination();
  assassinate(secondGame, getCurrentPlayerId(secondGame), secondGame.playerIds.find((playerId) => secondGame.roles[playerId] === 'merlin'));
  assert.equal(secondGame.winner, 'evil');
});

test('three failed missions win for evil without exposing individual mission votes', () => {
  const game = fixedGame();
  revealAll(game);
  for (let quest = 1; quest <= 3; quest += 1) {
    voteForTeam(game, game.playerIds.slice(0, getMissionSizes(5)[quest - 1]));
    castMissionVote(game, 'p1', true);
    castMissionVote(game, 'p2', false);
    while (game.phase === 'mission') castMissionVote(game, getCurrentPlayerId(game), true);
  }
  assert.equal(game.winner, 'evil');
  assert.equal('missionVotes' in getPublicState(game), false);
});
