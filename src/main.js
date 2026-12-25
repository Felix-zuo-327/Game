import { groupGamesByCategory } from './catalog.js';
import { createRegisteredGame, getGameAdapter, listGameEntries } from './game-registry.js';

const app = document.querySelector('#app');
const state = { screen: 'home', players: [], game: null, adapter: null, selectedTeam: new Set(), showingRole: false, confirmingExit: false, error: '' };

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function playerName(id) {
  return state.game?.players[id] ?? state.players.find((player) => player.id === id)?.name ?? '未知玩家';
}

function phaseName(phase) {
  const phases = { reveal: '身份确认', 'team-selection': '组建队伍', 'team-vote': '队伍表决', mission: '执行任务', assassination: '终局刺杀', complete: '本局结束' };
  return phases[phase] ?? '准备中';
}

function renderExitConfirmation() {
  if (!state.confirmingExit) return '';
  return '<div class="confirm-overlay" data-confirm-overlay><section class="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="exit-title" aria-describedby="exit-description"><span class="eyebrow">LEAVE THE TABLE?</span><h2 id="exit-title">退出当前对局？</h2><p id="exit-description">本机对局只保存在当前页面。退出后，本局进度会丢失。</p><div class="confirm-dialog__actions"><button class="decision-button decision-button--quiet" type="button" data-action="cancel-exit">继续本局</button><button class="decision-button decision-button--positive" type="button" data-action="confirm-exit">确认退出</button></div></section></div>';
}

function statusCopy(game) {
  if (game.status === 'playable') return '一台设备，轮流操作';
  if (game.status === 'needs-rules') return '规则待确定后接入';
  return '保留入口，等待开发';
}

function renderCatalogCard(game) {
  const playable = game.status === 'playable';
  return '<article class="game-card ' + (playable ? 'game-card--featured' : '') + '" data-game-card="' + escapeHtml(game.id) + '">' +
    '<div class="game-card__topline"><span class="game-card__symbol" aria-hidden="true">' + escapeHtml(game.icon) + '</span><span class="status-pill status-pill--' + escapeHtml(game.status) + '">' + escapeHtml(game.badge) + '</span></div>' +
    '<div class="game-card__copy"><span class="eyebrow">' + escapeHtml(game.category) + ' · ' + game.minPlayers + '–' + game.maxPlayers + ' 人</span><h3>' + escapeHtml(game.name) + '</h3><p>' + escapeHtml(game.description) + '</p></div>' +
    '<button class="game-card__button" type="button" data-action="' + (playable ? 'open-game' : 'show-status') + '" data-game-id="' + escapeHtml(game.id) + '" ' + (playable ? '' : 'disabled') + '>' + (playable ? '现在开局 <span aria-hidden="true">↗</span>' : escapeHtml(statusCopy(game))) + '</button></article>';
}

function renderHome() {
  const gameCatalog = listGameEntries();
  const groups = groupGamesByCategory();
  const categoryMarkup = groups.map(({ name, games }) => '<section class="catalog-group" aria-labelledby="group-' + name + '"><div class="catalog-group__heading"><h3 id="group-' + name + '">' + escapeHtml(name) + '</h3><span>' + String(games.length).padStart(2, '0') + ' GAMES</span></div><div class="game-grid">' + games.map(renderCatalogCard).join('') + '</div></section>').join('');
  app.innerHTML = '<main class="site-shell"><header class="site-header"><a class="brand" href="#home" data-action="home" aria-label="摸鱼游戏，回到首页"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>MOYU GAME CLUB</small></span></a><a class="header-link" href="#library" data-action="scroll-library">游戏目录 <span aria-hidden="true">↓</span></a></header>' +
    '<section class="hero" aria-labelledby="hero-title"><div class="hero__texture" aria-hidden="true"></div><div class="hero__content"><span class="eyebrow eyebrow--light"><i></i> 留一刻，给好玩的事</span><h1 id="hero-title">忙里偷闲，<br><em>开张小桌。</em></h1><p>朋友凑在一起，规则就交给游戏。<br>第一局阿瓦隆，已经备好。</p><a class="hero__button" href="#library" data-action="scroll-library">看看玩什么 <span aria-hidden="true">↓</span></a></div>' +
    '<div class="hero-art" aria-hidden="true"><div class="hero-art__orbit hero-art__orbit--one"></div><div class="hero-art__orbit hero-art__orbit--two"></div><div class="hero-art__moon"></div><div class="hero-art__tower"><span></span></div><div class="hero-art__flag">M</div><div class="hero-art__table"></div><div class="hero-art__token hero-art__token--one">?</div><div class="hero-art__token hero-art__token--two">♜</div><div class="hero-art__token hero-art__token--three">♠</div><div class="hero-art__caption">THE TABLE IS YOURS <span>EST. MMXXVI</span></div></div><div class="hero__seal"><span>让游戏</span><strong>简单<br>一点</strong></div><div class="hero__bottom"><span>朋友 · 推理 · 一点点好运</span><span>01 / 一起开局</span></div></section>' +
    '<section class="library" id="library" aria-labelledby="library-title"><div class="section-heading"><div><span class="eyebrow">挑个喜欢的，坐下来</span><h2 id="library-title">今天玩点<span>什么？</span></h2></div><span class="section-heading__aside">' + gameCatalog.length + ' 款收录<br>一款现在可玩</span></div>' + categoryMarkup + '</section>' +
    '<footer class="site-footer"><a class="brand brand--footer" href="#home" data-action="home"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>MOYU GAME CLUB</small></span></a><p>没有复杂门槛，只有下一轮。</p><span>© 2026 · 好好休息，认真玩耍</span></footer></main>';
}

function renderSetup() {
  if (!listGameEntries().some((game) => game.id === 'avalon' && game.adapterRegistered)) {
    state.error = '阿瓦隆游戏模块暂时不可用，请返回目录后重试。';
    return renderHome();
  }
  const count = Math.min(10, Math.max(5, state.players.length || 6));
  const names = Array.from({ length: count }, (_, index) => state.players[index]?.name ?? '玩家 ' + (index + 1));
  const options = Array.from({ length: 6 }, (_, index) => index + 5).map((value) => '<option value="' + value + '" ' + (value === count ? 'selected' : '') + '>' + value + ' 位</option>').join('');
  const fields = names.map((name, index) => '<label class="player-field"><span>' + String(index + 1).padStart(2, '0') + '</span><input name="player-' + index + '" maxlength="16" autocomplete="off" required value="' + escapeHtml(name) + '" aria-label="玩家 ' + (index + 1) + ' 昵称" /></label>').join('');
  app.innerHTML = '<main class="play-shell"><header class="play-header"><button class="back-link" type="button" data-action="home">← 游戏目录</button><a class="brand" href="#home" data-action="home"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>MOYU GAME CLUB</small></span></a><span class="mode-note">本机轮流游玩</span></header>' +
    '<section class="setup-layout"><div class="setup-intro"><span class="eyebrow">桌游 · 5–10 人</span><h1>一局<span>阿瓦隆</span></h1><p>第一位玩家确认身份后，把设备交给下一位。所有人确认完毕，就从队长提队开始。</p><div class="setup-note"><span class="setup-note__icon">✳</span><div><strong>一台设备 · 轮流传递</strong><p>身份会逐人单独展示。请确认身边的人暂时看不到屏幕。</p></div></div></div>' +
    '<form class="player-setup" id="player-form"><div class="player-setup__heading"><div><span class="eyebrow">GAME SETUP</span><h2>谁来坐桌？</h2></div><label class="select-wrap"><span class="sr-only">玩家人数</span><select id="player-count" name="count">' + options + '</select><span aria-hidden="true">⌄</span></label></div><div class="player-fields">' + fields + '</div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><button class="primary-button" type="submit">洗牌，分配身份 <span aria-hidden="true">↗</span></button><p class="fine-print">本机体验，不创建账号，不会保存本局身份。</p></form></section></main>';
}

function renderRoleReveal() {
  const playerId = state.adapter.getCurrentPlayerId(state.game);
  const role = state.adapter.getPlayerState(state.game, playerId);
  const card = state.showingRole
    ? '<span class="role-symbol" aria-hidden="true">' + (role.side === 'good' ? '✧' : '☾') + '</span><span class="eyebrow">' + escapeHtml(role.label) + '</span><h1>' + escapeHtml(role.name) + '</h1><p>' + escapeHtml(role.information) + '</p><small>记住身份，然后交给下一位。</small>'
    : '<span class="pass-card__icon" aria-hidden="true">◈</span><h1>' + escapeHtml(playerName(playerId)) + '</h1><p>请独自查看身份<br>准备好后再翻开。</p>';
  const action = state.showingRole ? 'acknowledge-role' : 'reveal-role';
  const button = state.showingRole ? (state.game.revealIndex === state.game.playerIds.length - 1 ? '隐藏身份，开始游戏' : '隐藏身份，交给下一位') : '查看我的身份';
  app.innerHTML = '<main class="play-shell"><header class="play-header"><button class="back-link" type="button" data-action="request-exit">退出本局</button><span class="brand brand--plain"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>阿瓦隆 · 身份确认</small></span></span><span class="progress-label">' + (state.game.revealIndex + 1) + ' / ' + state.game.playerIds.length + '</span></header><section class="pass-screen"><span class="eyebrow">PASS THE DEVICE</span><div class="pass-card ' + (state.showingRole ? 'pass-card--revealed' : '') + '">' + card + '</div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><button class="primary-button primary-button--center" type="button" data-action="' + action + '">' + button + ' <span aria-hidden="true">↗</span></button><p class="fine-print">其他玩家请暂时回避屏幕。</p></section>' + renderExitConfirmation() + '</main>';
}

function renderQuestTrack(publicState) {
  const sizes = state.adapter.getMissionSizes(state.game.playerIds.length);
  return '<div class="quest-track" aria-label="任务进展">' + Array.from({ length: 5 }, (_, index) => {
    const result = publicState.questResults[index];
    const current = publicState.quest === index + 1 && publicState.phase !== 'complete';
    const icon = result ? (result.success ? '✓' : '×') : sizes[index] + '人';
    return '<div class="quest-mark ' + (result ? (result.success ? 'quest-mark--success' : 'quest-mark--failure') : '') + ' ' + (current ? 'quest-mark--current' : '') + '"><span>0' + (index + 1) + '</span><strong>' + icon + '</strong></div>';
  }).join('') + '</div>';
}

function renderPlayers(publicState, selectedTeam = new Set()) {
  return '<div class="player-list">' + publicState.players.map((player, index) => {
    const leader = player.id === publicState.leaderId;
    const selected = publicState.team.includes(player.id) || selectedTeam.has(player.id);
    const current = player.id === publicState.currentPlayerId;
    return '<div class="seat-row ' + (current ? 'seat-row--current' : '') + ' ' + (selected ? 'seat-row--selected' : '') + '"><span class="seat-row__number">' + String(index + 1).padStart(2, '0') + '</span><span class="seat-row__name">' + escapeHtml(player.name) + (current ? '<small>正在操作</small>' : '') + '</span><span class="seat-row__badges">' + (leader ? '<span class="mini-badge">队长</span>' : '') + (publicState.team.includes(player.id) ? '<span class="mini-badge mini-badge--team">队员</span>' : '') + '</span></div>';
  }).join('') + '</div>';
}

function renderTable(message, content) {
  const view = state.adapter.getPublicState(state.game);
  app.innerHTML = '<main class="table-shell"><header class="play-header"><button class="back-link" type="button" data-action="request-exit">退出本局</button><span class="brand brand--plain"><span class="brand__mark" aria-hidden="true">闲</span><span class="brand__word">摸鱼游戏<small>阿瓦隆 · 本机轮流游玩</small></span></span><span class="phase-tag">' + phaseName(view.phase) + '</span></header><section class="table-layout"><div class="table-main"><div class="table-kicker"><span class="eyebrow">THE AVALON TABLE</span><span>第 ' + view.quest + ' / 5 轮</span></div><h1>' + message + '</h1>' + renderQuestTrack(view) + content + '</div><aside class="table-sidebar"><div class="sidebar-heading"><span class="eyebrow">玩家座位</span><span>' + view.players.length + ' 位在桌</span></div>' + renderPlayers(view, state.selectedTeam) + '<div class="sidebar-note"><span aria-hidden="true">✳</span>本机传屏模式：每位玩家按顺序操作，不需要创建房间或账号。</div></aside></section>' + renderExitConfirmation() + '</main>';
}

function renderTeamSelection() {
  const view = state.adapter.getPublicState(state.game);
  const required = state.adapter.getMissionSizes(state.game.playerIds.length)[state.game.quest - 1];
  const selectedNames = [...state.selectedTeam].map((id) => '<span>' + escapeHtml(playerName(id)) + '</span>').join('') || '<span class="selected-strip__empty">还没选人</span>';
  const candidates = view.players.map((player, index) => '<button type="button" class="candidate ' + (state.selectedTeam.has(player.id) ? 'candidate--selected' : '') + '" data-action="toggle-player" data-player-id="' + escapeHtml(player.id) + '" aria-pressed="' + state.selectedTeam.has(player.id) + '"><span>' + String(index + 1).padStart(2, '0') + '</span><strong>' + escapeHtml(player.name) + '</strong><i>' + (state.selectedTeam.has(player.id) ? '✓' : '+') + '</i></button>').join('');
  const content = '<div class="turn-banner"><span class="turn-banner__icon">♙</span><div><small>轮到队长提队</small><strong>' + escapeHtml(playerName(view.currentPlayerId)) + '</strong></div><span class="turn-banner__count">' + required + ' 人<br>出任务</span></div><div class="selection-tools"><p>点选 ' + required + ' 位队员，队长可以选自己。</p><span>' + state.selectedTeam.size + ' / ' + required + ' 已选</span></div><div class="candidate-grid">' + candidates + '</div><div class="selected-strip">本轮队伍 <div>' + selectedNames + '</div></div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><button class="primary-button" type="button" data-action="propose-team" ' + (state.selectedTeam.size === required ? '' : 'disabled') + '>交给大家表决 <span aria-hidden="true">↗</span></button>';
  renderTable('组一支队，<em>一起出发。</em>', content);
}

function renderTeamVote() {
  const view = state.adapter.getPublicState(state.game);
  const votes = Object.keys(state.game.teamVotes).length;
  const team = state.game.team.map(playerName).join('、');
  const content = '<div class="proposal-card"><span class="eyebrow">队长 ' + escapeHtml(playerName(view.leaderId)) + ' 提议</span><h2>这支队伍，<br>你信得过吗？</h2><p>' + escapeHtml(team) + '</p><div class="proposal-card__meter"><span style="width:' + (votes / state.game.playerIds.length) * 100 + '%"></span></div><small>' + (votes === 0 ? '表决尚未开始' : '已有 ' + votes + ' / ' + state.game.playerIds.length + ' 位完成表决') + ' · 结果在全员投票后公开</small></div><div class="turn-banner"><span class="turn-banner__icon">☞</span><div><small>把设备交给</small><strong>' + escapeHtml(playerName(view.currentPlayerId)) + '</strong></div><span class="turn-banner__count">私人<br>表决</span></div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><div class="decision-row"><button class="decision-button decision-button--quiet" type="button" data-action="team-vote" data-approve="false">拒绝队伍 <span>×</span></button><button class="decision-button decision-button--positive" type="button" data-action="team-vote" data-approve="true">同意出发 <span>✓</span></button></div>';
  renderTable('每个人都投，<em>结果稍后揭晓。</em>', content);
}

function renderMission() {
  const view = state.adapter.getPublicState(state.game);
  const id = view.currentPlayerId;
  const role = state.adapter.getPlayerState(state.game, id);
  const evil = role.side === 'evil';
  const votes = Object.keys(state.game.missionVotes).length;
  const buttons = '<button class="decision-button decision-button--positive" type="button" data-action="mission-vote" data-succeeds="true">' + (evil ? '让任务成功' : '确认任务成功') + ' <span>✓</span></button>' + (evil ? '<button class="decision-button decision-button--quiet" type="button" data-action="mission-vote" data-succeeds="false">秘密破坏 <span>×</span></button>' : '');
  const content = '<div class="mission-card"><span class="eyebrow">队员的私人行动</span><h2>愿这趟任务<br><em>平安回来。</em></h2><p>本轮队伍：' + escapeHtml(state.game.team.map(playerName).join('、')) + '</p><div class="mission-card__meter"><span style="width:' + (votes / state.game.team.length) * 100 + '%"></span></div><small>' + votes + ' / ' + state.game.team.length + ' 位队员已行动 · 结果不显示是谁投的</small></div><div class="turn-banner"><span class="turn-banner__icon">◈</span><div><small>队员确认身份后行动</small><strong>' + escapeHtml(playerName(id)) + '</strong></div><span class="turn-banner__count">' + escapeHtml(role.name) + '<br>私下查看</span></div><div class="private-reminder">身份：<strong>' + escapeHtml(role.name) + '</strong> · ' + escapeHtml(role.information) + '</div><p class="form-error" role="alert">' + escapeHtml(state.error) + '</p><div class="decision-row">' + buttons + '</div><p class="fine-print">你的身份与行动请勿透露给其他玩家。</p>';
  renderTable('任务在前，<em>立场在心。</em>', content);
}

function renderAssassination() {
  const view = state.adapter.getPublicState(state.game);
  const targets = view.players.filter((player) => player.id !== view.currentPlayerId).map((player, index) => '<button type="button" class="candidate" data-action="assassinate" data-player-id="' + escapeHtml(player.id) + '"><span>' + String(index + 1).padStart(2, '0') + '</span><strong>' + escapeHtml(player.name) + '</strong><i>↗</i></button>').join('');
  const content = '<div class="finale-card"><span class="finale-card__symbol">☾</span><span class="eyebrow">THE FINAL MOVE</span><h2>胜负未定，<br>刺客还有一击。</h2><p>把设备交给 ' + escapeHtml(playerName(view.currentPlayerId)) + '，选择你认为的梅林。</p></div><div class="candidate-grid candidate-grid--targets">' + targets + '</div><p class="fine-print">刺客选错，亚瑟阵营获胜。</p>';
  renderTable('梅林是谁？<em>最后一猜。</em>', content);
}

function renderComplete() {
  const view = state.adapter.getPublicState(state.game);
  const good = view.winner === 'good';
  const winner = good ? '亚瑟阵营' : '莫德雷德阵营';
  const recap = view.players.map((player, index) => '<div class="recap-row"><span>' + String(index + 1).padStart(2, '0') + '</span><strong>' + escapeHtml(player.name) + '</strong><span class="recap-role ' + (['merlin', 'loyal'].includes(view.roles[player.id]) ? 'recap-role--good' : 'recap-role--evil') + '">' + escapeHtml(state.adapter.getPlayerState(state.game, player.id).name) + '</span></div>').join('');
  const ending = view.assassinTarget ? '刺客选择了 ' + escapeHtml(playerName(view.assassinTarget)) + '。' : '五次队伍提案全部遭到否决。';
  const content = '<div class="result-card ' + (good ? 'result-card--good' : 'result-card--evil') + '"><span class="result-card__symbol">' + (good ? '✧' : '☾') + '</span><span class="eyebrow">THE GAME IS OVER</span><h2>' + winner + '<br><em>赢得本局。</em></h2><p>' + ending + '</p></div><div class="role-recap"><span class="eyebrow">身份揭晓</span>' + recap + '</div><button class="primary-button" type="button" data-action="new-game">再开一局 <span aria-hidden="true">↗</span></button>';
  renderTable('终于揭晓，<em>是你们赢了。</em>', content);
}

function render() {
  if (state.screen === 'home') return renderHome();
  if (state.screen === 'setup') return renderSetup();
  if (state.game?.phase === 'reveal') return renderRoleReveal();
  if (state.game?.phase === 'team-selection') return renderTeamSelection();
  if (state.game?.phase === 'team-vote') return renderTeamVote();
  if (state.game?.phase === 'mission') return renderMission();
  if (state.game?.phase === 'assassination') return renderAssassination();
  if (state.game?.phase === 'complete') return renderComplete();
  renderHome();
}

function runAction(action) {
  state.error = '';
  try {
    switch (action.type) {
      case 'open-game':
        state.screen = 'setup';
        state.players = Array.from({ length: 6 }, (_, index) => ({ id: 'p' + (index + 1), name: '玩家 ' + (index + 1) }));
        break;
      case 'home':
        state.screen = 'home';
        state.game = null;
        state.adapter = null;
        state.confirmingExit = false;
        state.players = [];
        break;
      case 'scroll-library':
        document.querySelector('#library')?.scrollIntoView({ behavior: 'smooth' });
        return;
      case 'toggle-player':
        if (state.selectedTeam.has(action.playerId)) state.selectedTeam.delete(action.playerId);
        else state.selectedTeam.add(action.playerId);
        break;
      case 'propose-team':
        state.adapter.actions.proposeTeam(state.game, state.adapter.getCurrentPlayerId(state.game), [...state.selectedTeam]);
        state.selectedTeam = new Set();
        break;
      case 'reveal-role':
        state.showingRole = true;
        break;
      case 'acknowledge-role':
        state.adapter.actions.acknowledgeRole(state.game, state.adapter.getCurrentPlayerId(state.game));
        state.showingRole = false;
        break;
      case 'request-exit':
        state.confirmingExit = true;
        break;
      case 'cancel-exit':
        state.confirmingExit = false;
        break;
      case 'confirm-exit':
        state.confirmingExit = false;
        state.screen = 'home';
        state.game = null;
        state.adapter = null;
        state.players = [];
        state.selectedTeam = new Set();
        break;
      case 'team-vote':
        state.adapter.actions.castTeamVote(state.game, state.adapter.getCurrentPlayerId(state.game), action.approve);
        break;
      case 'mission-vote':
        state.adapter.actions.castMissionVote(state.game, state.adapter.getCurrentPlayerId(state.game), action.succeeds);
        break;
      case 'assassinate':
        state.adapter.actions.assassinate(state.game, state.adapter.getCurrentPlayerId(state.game), action.playerId);
        break;
      case 'new-game':
        state.screen = 'setup';
        state.game = null;
        state.adapter = null;
        break;
      default:
        return;
    }
    render();
    if (action.type === 'home') window.scrollTo({ top: 0, behavior: 'instant' });
  } catch (error) {
    state.error = error instanceof Error ? error.message : '这一步没有完成，请再试一次。';
    render();
  }
}

app.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled) return;
  runAction({ type: target.dataset.action, gameId: target.dataset.gameId, playerId: target.dataset.playerId, approve: target.dataset.approve === 'true', succeeds: target.dataset.succeeds === 'true' });
});

app.addEventListener('change', (event) => {
  if (event.target.id !== 'player-count') return;
  const oldNames = state.players.map((player) => player.name);
  state.players = Array.from({ length: Number(event.target.value) }, (_, index) => ({ id: 'p' + (index + 1), name: oldNames[index] ?? '玩家 ' + (index + 1) }));
  state.error = '';
  renderSetup();
});

app.addEventListener('submit', (event) => {
  if (event.target.id !== 'player-form') return;
  event.preventDefault();
  const form = new FormData(event.target);
  const count = Number(form.get('count'));
  const players = Array.from({ length: count }, (_, index) => ({ id: 'p' + (index + 1), name: String(form.get('player-' + index) ?? '').trim() }));
  try {
    state.game = createRegisteredGame('avalon', players);
    state.adapter = getGameAdapter('avalon');
    state.players = players;
    state.screen = 'play';
    state.selectedTeam = new Set();
    state.showingRole = false;
    state.error = '';
    render();
  } catch (error) {
    state.error = error instanceof Error ? error.message : '设置没有完成，请检查玩家名单。';
    renderSetup();
  }
});

render();
