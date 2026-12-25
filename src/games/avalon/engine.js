export const MISSION_SIZES = Object.freeze({
  5: [2, 3, 2, 3, 3],
  6: [2, 3, 4, 3, 4],
  7: [2, 3, 3, 4, 4],
  8: [3, 4, 4, 5, 5],
  9: [3, 4, 4, 5, 5],
  10: [3, 4, 4, 5, 5],
});

const ROLE_INFO = Object.freeze({
  merlin: { name: '梅林', side: 'good', label: '亚瑟阵营', color: 'good' },
  loyal: { name: '忠臣', side: 'good', label: '亚瑟阵营', color: 'good' },
  assassin: { name: '刺客', side: 'evil', label: '莫德雷德阵营', color: 'evil' },
  minion: { name: '爪牙', side: 'evil', label: '莫德雷德阵营', color: 'evil' },
});

const SEATS = Object.freeze({
  5: { good: 3, evil: 2 },
  6: { good: 4, evil: 2 },
  7: { good: 4, evil: 3 },
  8: { good: 5, evil: 3 },
  9: { good: 6, evil: 3 },
  10: { good: 6, evil: 4 },
});

function normalizePlayers(players) {
  if (!Array.isArray(players) || players.length < 5 || players.length > 10) {
    throw new Error('阿瓦隆需要 5 至 10 名玩家。');
  }

  const normalizedPlayers = players.map((player) => {
    if (!player || typeof player !== 'object' || Array.isArray(player)) {
      throw new Error('玩家信息必须包含有效座位编号和姓名。');
    }

    const rawId = player.id;
    if (typeof rawId !== 'string' && !(typeof rawId === 'number' && Number.isFinite(rawId))) {
      throw new Error('玩家 ID 必须是非空字符串或有限数字。');
    }

    const id = String(rawId).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) || id === '__proto__' || id === 'constructor' || id === 'prototype') {
      throw new Error('玩家 ID 格式无效。');
    }
    if (typeof player.name !== 'string' || player.name.trim() === '') {
      throw new Error('每位玩家都需要有效姓名。');
    }

    return { id, name: player.name.trim() };
  });

  if (new Set(normalizedPlayers.map((player) => player.id)).size !== normalizedPlayers.length) {
    throw new Error('玩家 ID 规范化后不能重复。');
  }

  return normalizedPlayers;
}

function shuffle(values, randomInt) {
  const shuffled = [...values];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const otherIndex = randomInt(index + 1);
    if (!Number.isInteger(otherIndex) || otherIndex < 0 || otherIndex >= index + 1) {
      throw new Error('随机数函数必须返回 [0, maxExclusive) 范围内的整数。');
    }
    [shuffled[index], shuffled[otherIndex]] = [shuffled[otherIndex], shuffled[index]];
  }
  return shuffled;
}

function secureRandomInt(maxExclusive) {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('当前环境没有安全随机数支持，请使用现代浏览器打开游戏。');
  }
  const value = new Uint32Array(1);
  const range = 0x1_0000_0000;
  const limit = range - (range % maxExclusive);
  do {
    globalThis.crypto.getRandomValues(value);
  } while (value[0] >= limit);
  return value[0] % maxExclusive;
}

function roleFor(roleId) {
  return ROLE_INFO[roleId];
}

export function getMissionSizes(playerCount) {
  const sizes = MISSION_SIZES[playerCount];
  if (!sizes) throw new Error('阿瓦隆需要 5 至 10 名玩家。');
  return sizes;
}

export function createGame(players, randomInt = secureRandomInt) {
  const normalizedPlayers = normalizePlayers(players);
  if (typeof randomInt !== 'function') {
    throw new Error('随机数函数必须可调用。');
  }

  const seatCounts = SEATS[normalizedPlayers.length];
  const roleIds = [
    'merlin',
    ...Array(seatCounts.good - 1).fill('loyal'),
    'assassin',
    ...Array(seatCounts.evil - 1).fill('minion'),
  ];
  const shuffledRoles = shuffle(roleIds, randomInt);
  const playerIds = normalizedPlayers.map((player) => player.id);
  const playerNames = Object.fromEntries(normalizedPlayers.map((player) => [player.id, player.name]));
  const roles = Object.fromEntries(normalizedPlayers.map((player, index) => [player.id, shuffledRoles[index]]));

  return {
    gameId: 'avalon',
    gameVersion: 1,
    playerIds,
    players: playerNames,
    roles,
    phase: 'reveal',
    revealIndex: 0,
    quest: 1,
    questResults: [],
    leaderIndex: 0,
    team: [],
    teamVotes: {},
    missionVotes: {},
    consecutiveRejections: 0,
    lastOutcome: null,
    winner: null,
    assassinTarget: null,
  };
}

export function getCurrentPlayerId(state) {
  if (state.phase === 'reveal') return state.playerIds[state.revealIndex];
  if (state.phase === 'team-selection') return state.playerIds[state.leaderIndex];
  if (state.phase === 'team-vote') return state.playerIds[Object.keys(state.teamVotes).length];
  if (state.phase === 'mission') {
    return state.team.find((playerId) => !(playerId in state.missionVotes));
  }
  if (state.phase === 'assassination') {
    return Object.entries(state.roles).find(([, roleId]) => roleId === 'assassin')?.[0];
  }
  return null;
}

export function getPrivateRole(state, playerId) {
  const roleId = state.roles[playerId];
  const role = roleFor(roleId);
  if (!role) throw new Error('未找到该玩家的身份。');

  let information = '没有其他玩家的身份信息。';
  if (roleId === 'merlin') {
    const evilPlayers = state.playerIds
      .filter((id) => id !== playerId && roleFor(state.roles[id]).side === 'evil')
      .map((id) => state.players[id]);
    information = '你认出了莫德雷德阵营：' + evilPlayers.join('、') + '。';
  } else if (role.side === 'evil') {
    const evilPlayers = state.playerIds
      .filter((id) => id !== playerId && roleFor(state.roles[id]).side === 'evil')
      .map((id) => state.players[id]);
    information = evilPlayers.length > 0
      ? '你的同伴：' + evilPlayers.join('、') + '。'
      : '你是唯一的莫德雷德阵营成员。';
  }

  return { id: roleId, ...role, information };
}

function checkCurrentPlayer(state, playerId) {
  if (getCurrentPlayerId(state) !== playerId) throw new Error('现在还不是这位玩家的操作时间。');
}

function advanceLeader(state) {
  state.leaderIndex = (state.leaderIndex + 1) % state.playerIds.length;
}

function finishWith(state, winner) {
  state.phase = 'complete';
  state.winner = winner;
}

export function acknowledgeRole(state, playerId) {
  if (state.phase !== 'reveal') throw new Error('身份确认阶段已经结束。');
  checkCurrentPlayer(state, playerId);
  state.revealIndex += 1;
  if (state.revealIndex === state.playerIds.length) state.phase = 'team-selection';
}

export function proposeTeam(state, playerId, teamPlayerIds) {
  if (state.phase !== 'team-selection') throw new Error('当前不是提议队伍阶段。');
  checkCurrentPlayer(state, playerId);
  if (!Array.isArray(teamPlayerIds) || new Set(teamPlayerIds).size !== teamPlayerIds.length) {
    throw new Error('队伍中的玩家不能重复。');
  }
  const requiredSize = getMissionSizes(state.playerIds.length)[state.quest - 1];
  if (teamPlayerIds.length !== requiredSize) {
    throw new Error('第 ' + state.quest + ' 轮需要选出 ' + requiredSize + ' 位队员。');
  }
  if (teamPlayerIds.some((id) => !state.playerIds.includes(id))) {
    throw new Error('队伍中包含不存在的玩家。');
  }
  state.team = [...teamPlayerIds];
  state.teamVotes = {};
  state.phase = 'team-vote';
}

export function castTeamVote(state, playerId, approved) {
  if (state.phase !== 'team-vote') throw new Error('当前不是队伍表决阶段。');
  checkCurrentPlayer(state, playerId);
  if (typeof approved !== 'boolean') throw new Error('需要选择同意或拒绝。');
  state.teamVotes[playerId] = approved;
  if (Object.keys(state.teamVotes).length !== state.playerIds.length) return;
  const approvals = Object.values(state.teamVotes).filter(Boolean).length;
  const approvedByMajority = approvals > state.playerIds.length / 2;
  state.lastOutcome = { kind: 'team', approved: approvedByMajority, approvals };
  state.teamVotes = {};
  if (approvedByMajority) {
    state.consecutiveRejections = 0;
    state.missionVotes = {};
    state.phase = 'mission';
    return;
  }
  state.consecutiveRejections += 1;
  if (state.consecutiveRejections === 5) {
    finishWith(state, 'evil');
    return;
  }
  advanceLeader(state);
  state.phase = 'team-selection';
}

export function castMissionVote(state, playerId, succeeds) {
  if (state.phase !== 'mission') throw new Error('当前不是任务行动阶段。');
  if (!state.team.includes(playerId)) throw new Error('只有本轮队员可以执行任务。');
  checkCurrentPlayer(state, playerId);
  if (typeof succeeds !== 'boolean') throw new Error('需要选择任务成功或失败。');
  const isEvil = roleFor(state.roles[playerId]).side === 'evil';
  if (!isEvil && !succeeds) throw new Error('忠臣只能让任务成功。');
  state.missionVotes[playerId] = succeeds;
  if (Object.keys(state.missionVotes).length !== state.team.length) return;
  const failures = Object.values(state.missionVotes).filter((vote) => !vote).length;
  const failureThreshold = state.quest === 4 && state.playerIds.length >= 7 ? 2 : 1;
  const missionSucceeded = failures < failureThreshold;
  const missionResult = { quest: state.quest, success: missionSucceeded };
  state.questResults.push(missionResult);
  state.lastOutcome = { kind: 'mission', ...missionResult };
  state.missionVotes = {};
  state.consecutiveRejections = 0;
  const successes = state.questResults.filter((result) => result.success).length;
  const failedMissions = state.questResults.length - successes;
  if (successes === 3) {
    state.phase = 'assassination';
    return;
  }
  if (failedMissions === 3) {
    finishWith(state, 'evil');
    return;
  }
  state.quest += 1;
  advanceLeader(state);
  state.phase = 'team-selection';
}

export function assassinate(state, playerId, targetId) {
  if (state.phase !== 'assassination') throw new Error('当前不是刺杀阶段。');
  checkCurrentPlayer(state, playerId);
  if (!state.playerIds.includes(targetId) || targetId === playerId) {
    throw new Error('请选择一位其他玩家。');
  }
  state.assassinTarget = targetId;
  finishWith(state, state.roles[targetId] === 'merlin' ? 'evil' : 'good');
}

export function getPublicState(state) {
  return {
    gameId: state.gameId,
    phase: state.phase,
    players: state.playerIds.map((id) => ({ id, name: state.players[id] })),
    quest: state.quest,
    questResults: state.questResults.map((result) => ({ ...result })),
    leaderId: state.playerIds[state.leaderIndex],
    team: [...state.team],
    currentPlayerId: getCurrentPlayerId(state),
    teamVotesRemaining: Object.keys(state.teamVotes).length,
    missionVotesRemaining: Object.keys(state.missionVotes).length,
    consecutiveRejections: state.consecutiveRejections,
    lastOutcome: state.lastOutcome ? { ...state.lastOutcome } : null,
    winner: state.winner,
    assassinTarget: state.assassinTarget,
    roles: state.phase === 'complete' ? { ...state.roles } : undefined,
  };
}

export const avalonGameAdapter = Object.freeze({
  id: 'avalon',
  version: 1,
  minPlayers: 5,
  maxPlayers: 10,
  createGame,
  getPublicState,
  getPlayerState: getPrivateRole,
  getCurrentPlayerId,
  getMissionSizes,
  actions: Object.freeze({
    acknowledgeRole,
    proposeTeam,
    castTeamVote,
    castMissionVote,
    assassinate,
  }),
});
