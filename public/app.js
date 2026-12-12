const socket = io({ transports: ['websocket', 'polling'] });

const $ = (id) => document.getElementById(id);
const homeScreen = $('homeScreen');
const roomScreen = $('roomScreen');
const usernameInput = $('usernameInput');
const joinCodeInput = $('joinCodeInput');
const entryError = $('entryError');
const canvas = $('drawCanvas');
const ctx = canvas.getContext('2d');

let myId = null;
let state = null;
let myWord = null;
let lastPhase = null;
let selectedVoteTarget = null;
let penSize = 0.011;
let completedStrokes = [];
let activeStrokes = new Map();
let localActiveStroke = null;
let isDrawing = false;
let replayToken = 0;
let toastTimer = null;
let seenChatIds = new Set();
let speakingPlayers = new Set();

const peerConnections = new Map();
const speakingState = { joined: false, muted: false, analyser: null, source: null, audioCtx: null, timer: null, isSpeaking: false };

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function showToast(message, isError = false) {
  const toast = $('toast');
  toast.textContent = message;
  toast.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.className = 'toast'; }, 3400);
}
function formatTime(ms) {
  if (!ms || ms < 0) ms = 0;
  const total = Math.ceil(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
function getPlayer(id) {
  return state ? state.players.find((p) => p.id === id) : null;
}
function myPlayer() {
  return getPlayer(myId);
}
function playerById(id) {
  return state ? state.players.find((p) => p.id === id) : null;
}
function inviteLink() {
  return state ? `${window.location.origin}/?room=${state.code}` : window.location.origin;
}

/* ---------- Entry ---------- */
usernameInput.value = localStorage.getItem('imposterArtistName') || '';
const urlCode = new URLSearchParams(window.location.search).get('room');
if (urlCode) joinCodeInput.value = urlCode.toUpperCase();

function currentName() {
  const name = usernameInput.value.trim();
  if (!name) {
    entryError.textContent = 'Pahila username lekhnus.';
    usernameInput.focus();
    return null;
  }
  localStorage.setItem('imposterArtistName', name);
  return name;
}
$('entryForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = currentName();
  if (name) socket.emit('createRoom', { name });
});
$('joinRoomBtn').addEventListener('click', () => {
  const name = currentName();
  const code = joinCodeInput.value.trim().toUpperCase();
  if (!name) return;
  if (!code) {
    entryError.textContent = 'Room code halnus, athawa host bata invite link kholnus.';
    joinCodeInput.focus();
    return;
  }
  socket.emit('joinRoom', { name, code });
});
socket.on('roomError', (message) => {
  entryError.textContent = message;
  showToast(message, true);
});
socket.on('toast', (message) => showToast(message, true));

/* ---------- Room ---------- */
socket.on('roomJoined', ({ playerId, state: roomState }) => {
  myId = playerId;
  state = roomState;
  myWord = null;
  selectedVoteTarget = null;
  completedStrokes = roomState.strokes || [];
  activeStrokes = new Map();
  lastPhase = roomState.phase;
  homeScreen.classList.add('hidden');
  roomScreen.classList.remove('hidden');
  localStorage.setItem('imposterArtistName', usernameInput.value.trim());
  $('chatMessages').innerHTML = '';
  seenChatIds = new Set();
  (roomState.chat || []).forEach(appendChatMessage);
  renderState();
  requestAnimationFrame(resizeCanvas);
  window.scrollTo({ top: 0 });
});
socket.on('roomUpdated', (roomState) => {
  const previousPhase = state ? state.phase : null;
  state = roomState;
  completedStrokes = roomState.strokes || [];
  if (roomState.phase !== 'discussion') selectedVoteTarget = roomState.phase === 'discussion' ? selectedVoteTarget : null;
  if (previousPhase !== roomState.phase) {
    if (['lobby', 'word'].includes(roomState.phase)) {
      activeStrokes.clear();
      localActiveStroke = null;
      isDrawing = false;
    }
    if (roomState.phase === 'discussion') selectedVoteTarget = null;
  }
  if (roomState.currentStroke && roomState.currentStroke.playerId !== myId && !activeStrokes.has(roomState.currentStroke.playerId)) {
    activeStrokes.set(roomState.currentStroke.playerId, {
      playerId: roomState.currentStroke.playerId,
      color: roomState.currentStroke.color,
      size: roomState.currentStroke.size,
      points: [...roomState.currentStroke.points],
    });
  }
  renderState();
});
socket.on('yourWord', (data) => {
  myWord = data;
  renderSecretWord();
  renderState();
});
socket.on('roomLeft', () => {
  window.location.href = '/';
});

$('copyLinkBtn').addEventListener('click', async () => {
  const link = inviteLink();
  try {
    await navigator.clipboard.writeText(link);
    showToast('Invite link copy bhayo!');
  } catch {
    window.prompt('Copy this invite link:', link);
  }
});
$('leaveRoomBtn').addEventListener('click', () => {
  cleanupVoice(false);
  socket.emit('leaveRoom');
  setTimeout(() => { window.location.href = '/'; }, 250);
});
$('startGameBtn').addEventListener('click', () => socket.emit('startGame'));
$('addBotBtn').addEventListener('click', () => socket.emit('addBot'));
$('backLobbyBtn').addEventListener('click', () => socket.emit('backToLobby'));
$('submitVoteBtn').addEventListener('click', () => {
  if (selectedVoteTarget) socket.emit('submitVote', { targetId: selectedVoteTarget });
});

/* ---------- Chat ---------- */
$('chatForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text) return;
  socket.emit('sendChat', { text });
  input.value = '';
  input.focus();
});
function appendChatMessage(message) {
  if (!message || seenChatIds.has(message.id)) return;
  seenChatIds.add(message.id);
  const box = $('chatMessages');
  const row = document.createElement('div');
  row.className = `chat-msg${message.playerId === myId ? ' mine' : ''}${message.isSystem ? ' system' : ''}`;
  if (!message.isSystem) {
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.style.setProperty('--person-color', message.color || '#93c5fd');
    avatar.textContent = (message.name || '?').trim().slice(0, 1).toUpperCase();
    row.appendChild(avatar);
  }
  const bubble = document.createElement('div');
  bubble.className = 'chat-bubble';
  if (!message.isSystem) {
    const who = document.createElement('span');
    who.className = 'chat-name';
    who.textContent = `${message.name}${message.playerId === myId ? ' (You)' : ''}${message.isBot ? ' • Bot' : ''}`;
    bubble.appendChild(who);
  }
  bubble.appendChild(document.createTextNode(message.text));
  row.appendChild(bubble);
  box.appendChild(row);
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  if (nearBottom || message.playerId === myId || message.isSystem) box.scrollTop = box.scrollHeight;
}
socket.on('chatMessage', appendChatMessage);

/* ---------- Canvas drawing ---------- */
function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  };
}
function canDrawNow() {
  return Boolean(state && state.phase === 'drawing' && state.currentPlayerId === myId && !localActiveStroke);
}
function paintPaper() {
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = '#fff8e7';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(59,130,246,.13)';
  ctx.lineWidth = Math.max(1, w * 0.0012);
  for (let i = 1; i < 12; i += 1) {
    ctx.beginPath();
    ctx.moveTo(0, (h / 12) * i);
    ctx.lineTo(w, (h / 12) * i);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(239,68,68,.18)';
  ctx.beginPath();
  ctx.moveTo(w * 0.055, 0);
  ctx.lineTo(w * 0.055, h);
  ctx.stroke();
  ctx.fillStyle = 'rgba(100,116,139,.22)';
  for (let i = 0; i < 8; i += 1) {
    ctx.beginPath();
    ctx.arc(w * 0.027, h * (0.08 + i * 0.115), Math.max(3, w * 0.007), 0, Math.PI * 2);
    ctx.fill();
  }
}
function drawSegment(stroke, from, to) {
  if (!from || !to) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = Math.max(2, stroke.size * w);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (from.x === to.x && from.y === to.y) {
    ctx.beginPath();
    ctx.arc(to.x * w, to.y * h, Math.max(1.5, ctx.lineWidth / 2), 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(from.x * w, from.y * h);
    ctx.lineTo(to.x * w, to.y * h);
    ctx.stroke();
  }
  ctx.restore();
}
function drawStroke(stroke) {
  if (!stroke || !stroke.points || !stroke.points.length) return;
  if (stroke.points.length === 1) {
    drawSegment(stroke, stroke.points[0], stroke.points[0]);
    return;
  }
  for (let i = 1; i < stroke.points.length; i += 1) drawSegment(stroke, stroke.points[i - 1], stroke.points[i]);
}
function drawAll() {
  paintPaper();
  completedStrokes.forEach(drawStroke);
  activeStrokes.forEach(drawStroke);
  if (localActiveStroke) drawStroke(localActiveStroke);
  updateCanvasCursor();
}
function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(rect.width * dpr);
  const height = Math.round(rect.height * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  drawAll();
}
function updateCanvasCursor() {
  canvas.classList.toggle('can-draw', canDrawNow());
  canvas.classList.toggle('disabled', !canDrawNow());
}
window.addEventListener('resize', () => resizeCanvas());
if ('ResizeObserver' in window) new ResizeObserver(() => resizeCanvas()).observe(canvas);

canvas.addEventListener('pointerdown', (event) => {
  if (!canDrawNow()) return;
  event.preventDefault();
  canvas.setPointerCapture(event.pointerId);
  const point = canvasPoint(event);
  const me = myPlayer();
  localActiveStroke = { playerId: myId, color: me ? me.color : '#111827', size: penSize, points: [point] };
  isDrawing = true;
  drawSegment(localActiveStroke, point, point);
  socket.emit('drawStart', { ...point, size: penSize });
  $('clearStrokeBtn').disabled = false;
});
canvas.addEventListener('pointermove', (event) => {
  if (!isDrawing || !localActiveStroke) return;
  event.preventDefault();
  const point = canvasPoint(event);
  const previous = localActiveStroke.points[localActiveStroke.points.length - 1];
  if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) < 0.0015) return;
  localActiveStroke.points.push(point);
  drawSegment(localActiveStroke, previous, point);
  socket.emit('drawPoint', point);
});
function finishLocalStroke(event) {
  if (!isDrawing || !localActiveStroke) return;
  if (event) event.preventDefault();
  isDrawing = false;
  socket.emit('drawEnd');
  $('clearStrokeBtn').disabled = true;
}
canvas.addEventListener('pointerup', finishLocalStroke);
canvas.addEventListener('pointercancel', finishLocalStroke);
$('clearStrokeBtn').addEventListener('click', () => {
  if (!localActiveStroke) return;
  localActiveStroke = null;
  isDrawing = false;
  socket.emit('cancelStroke');
  drawAll();
  $('clearStrokeBtn').disabled = true;
});
document.querySelectorAll('.pen-size').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('.pen-size').forEach((b) => b.classList.remove('active'));
    button.classList.add('active');
    penSize = Number(button.dataset.size);
  });
});
socket.on('strokeStart', (stroke) => {
  if (stroke.playerId === myId) return;
  activeStrokes.set(stroke.playerId, { ...stroke, points: [...stroke.points] });
  drawSegment(stroke, stroke.points[0], stroke.points[0]);
});
socket.on('strokePoint', ({ playerId, point }) => {
  const stroke = activeStrokes.get(playerId);
  if (!stroke) return;
  const previous = stroke.points[stroke.points.length - 1];
  stroke.points.push(point);
  drawSegment(stroke, previous, point);
});
socket.on('strokeEnd', ({ stroke }) => {
  activeStrokes.delete(stroke.playerId);
  if (stroke.playerId === myId) localActiveStroke = null;
  if (!completedStrokes.some((s) => s.playerId === stroke.playerId && s.points.length === stroke.points.length && s.points[0] && stroke.points[0] && s.points[0].x === stroke.points[0].x && s.points[0].y === stroke.points[0].y)) {
    completedStrokes.push(stroke);
  }
  drawAll();
});
socket.on('strokeCancelled', ({ playerId }) => {
  activeStrokes.delete(playerId);
  if (playerId === myId) localActiveStroke = null;
  drawAll();
});
$('replayBtn').addEventListener('click', replayStrokes);
async function replayStrokes() {
  if (!state || !completedStrokes.length || replayToken) return;
  const token = ++replayToken;
  $('replayBtn').disabled = true;
  paintPaper();
  for (const stroke of completedStrokes) {
    for (let i = 1; i < stroke.points.length; i += 1) {
      if (token !== replayToken) return;
      drawSegment(stroke, stroke.points[i - 1], stroke.points[i]);
      await new Promise((resolve) => setTimeout(resolve, 28));
    }
    await new Promise((resolve) => setTimeout(resolve, 180));
  }
  replayToken = 0;
  drawAll();
  updateButtons();
}

/* ---------- Rendering ---------- */
function renderSecretWord() {
  const wordEl = $('secretWord');
  const subEl = $('secretWordSub');
  if (!myWord) {
    wordEl.textContent = 'Waiting...';
    subEl.textContent = state && state.phase === 'lobby' ? 'Start game garepachi word aauchha' : 'Word load hundai cha...';
    return;
  }
  wordEl.textContent = `${myWord.word} ${myWord.emoji || ''}`;
  subEl.textContent = myWord.isImposter ? 'Imposter word — related cha, tara normal bhanda farak!' : 'Imposter got a different, related word!';
}
function phaseCopy() {
  if (!state) return {};
  const current = state.currentPlayerId ? playerById(state.currentPlayerId) : null;
  const host = playerById(state.hostId);
  switch (state.phase) {
    case 'lobby':
      return {
        title: 'Lobby — Chat & Voice 🎙',
        banner: 'Lobby ma sathiharu sanga chat garna hos. Host le sabai ready bhayepachi Start garxa.',
        label: 'LOBBY',
      };
    case 'word':
      return {
        title: 'Secret Word Reveal 👀',
        banner: 'Afno secret word hera! Imposter le matra related arko word paucha.',
        label: 'WORD',
      };
    case 'drawing':
      return {
        title: 'Drawing — One Stroke Per Turn ✏️',
        banner: current && current.id === myId ? 'Your turn! Euta stroke kor, pen uthayeshi arko player ko palo.' : `${current ? current.name : 'Someone'} is drawing...`,
        label: 'DRAWING',
      };
    case 'discussion':
      return {
        title: 'Discussion & Voting 🗳',
        banner: 'Final canvas hera! Kasle sus stroke koryo? Voice/chat ma chhalfal garera vote halnu hos.',
        label: 'DISCUSSION',
      };
    case 'result':
      return {
        title: 'Round Result 🎉',
        banner: state.result ? `${state.result.title} Imposter: ${state.result.imposterName}` : 'Result',
        label: 'RESULT',
      };
    default:
      return { title: state.phase, banner: '', label: state.phase.toUpperCase() };
  }
}
function renderState() {
  if (!state) return;
  renderSecretWord();
  const copy = phaseCopy();
  $('phaseTitle').textContent = copy.title;
  $('roundStatus').textContent = state.phase === 'lobby'
    ? `Room ${state.code} • ${state.players.length} players connected`
    : `Round ${state.round} • Room ${state.code} • ${state.players.length} players`;
  const banner = $('turnBanner');
  banner.textContent = copy.banner;
  banner.classList.toggle('mine', state.phase === 'drawing' && state.currentPlayerId === myId);
  $('phaseLabel').textContent = copy.label;
  $('roomCodeText').textContent = state.code;
  $('inviteLinkText').textContent = inviteLink();
  $('playerCount').textContent = `${state.players.length}/8`;

  const wordModal = $('wordModal');
  if (state.phase === 'word' && myWord) {
    wordModal.classList.remove('hidden');
    $('modalWord').textContent = `${myWord.word} ${myWord.emoji || ''}`;
    $('modalWordSub').textContent = myWord.isImposter
      ? 'You are the imposter — yo tapai ko related word ho. Normal jasari act garnus!'
      : 'Imposter got a different, related word!';
  } else {
    wordModal.classList.add('hidden');
  }

  renderPlayers();
  renderVoteCards();
  renderResult();
  updateButtons();
  updateTimers();
  updateCanvasCursor();
  lastPhase = state.phase;
}
function renderPlayers() {
  const list = $('playerList');
  list.innerHTML = '';
  const host = playerById(state.hostId);
  state.players.forEach((player) => {
    const row = document.createElement('div');
    row.className = `player-row${player.speaking || speakingPlayers.has(player.id) ? ' speaking' : ''}${state.currentPlayerId === player.id ? ' current' : ''}`;
    row.dataset.speakingFor = player.id;
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.style.setProperty('--person-color', player.color);
    avatar.textContent = player.name.slice(0, 1).toUpperCase();
    const text = document.createElement('div');
    const badges = [player.id === myId ? 'You' : '', player.id === state.hostId ? 'Host' : '', player.isBot ? 'Bot' : ''].filter(Boolean).join(' • ');
    text.innerHTML = `<div class="p-name">${escapeHtml(player.name)}</div><div class="p-meta">${escapeHtml(badges)} ${player.score} pts • ${player.strokeCount} stroke</div>`;
    const spacer = document.createElement('div');
    spacer.className = 'spacer';
    const mic = document.createElement('span');
    mic.textContent = player.isBot ? 'BOT' : player.inVoice ? (player.voiceMuted ? '🎙✕' : '🎙') : '🎙…';
    mic.className = player.inVoice && !player.voiceMuted ? 'mic-on' : 'mic-off';
    row.append(avatar, text, spacer, mic);
    if (player.isBot && state.hostId === myId && ['lobby', 'result'].includes(state.phase)) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => socket.emit('removeBot', { playerId: player.id }));
      row.appendChild(remove);
    }
    list.appendChild(row);
  });

  const peers = $('voicePeers');
  peers.innerHTML = '';
  state.players.filter((p) => p.inVoice).forEach((player) => {
    const chip = document.createElement('span');
    chip.className = `voice-chip${player.speaking || speakingPlayers.has(player.id) ? ' speaking' : ''}`;
    chip.dataset.speakingFor = player.id;
    chip.textContent = `🎙 ${player.name}${player.voiceMuted ? ' (muted)' : ''}`;
    peers.appendChild(chip);
  });
  const inCall = state.players.filter((p) => p.inVoice).length;
  $('voiceCount').textContent = `${inCall} in call`;
  $('voiceStatusTop').textContent = speakingState.joined ? `🎙 Voice: ${inCall} in call` : '🎙 Voice: tap Join Voice';
}
function renderVoteCards() {
  const box = $('playerCards');
  box.innerHTML = '';
  const maxScore = Math.max(1, ...state.players.map((p) => p.score));
  const maxVotes = Math.max(0, ...state.players.map((p) => p.voteCount));
  state.players.forEach((player) => {
    const card = document.createElement('button');
    card.type = 'button';
    const isMine = player.id === myId;
    const selectable = state.phase === 'discussion' && !isMine;
    card.className = [
      'vote-card',
      selectable ? 'selectable' : '',
      selectedVoteTarget === player.id ? 'selected' : '',
      state.phase === 'discussion' && player.voteCount === maxVotes && maxVotes > 0 ? 'sus' : '',
      state.currentPlayerId === player.id ? 'current' : '',
      player.speaking || speakingPlayers.has(player.id) ? 'speaking' : '',
    ].filter(Boolean).join(' ');
    card.dataset.speakingFor = player.id;
    card.disabled = !selectable;
    card.innerHTML = `
      <div class="vote-card-head"><span class="avatar" style="--person-color:${player.color}">${escapeHtml(player.name.slice(0, 1).toUpperCase())}</span><span>${escapeHtml(player.name)}${isMine ? ' (You)' : ''}</span></div>
      <div class="vote-meta">${player.score} pts • ${player.strokeCount} strokes<br>${player.voteCount} votes ${player.submittedVote ? '• ✓ voted' : ''}${state.currentPlayerId === player.id ? ' • drawing now' : ''}</div>
      <div class="score-bar"><i style="width:${Math.round((player.score / maxScore) * 100)}%"></i></div>`;
    card.addEventListener('click', () => {
      selectedVoteTarget = player.id;
      renderVoteCards();
      updateButtons();
    });
    box.appendChild(card);
  });
  $('voteProgress').textContent = `Votes: ${state.submittedCount}/${state.participantCount || state.players.length}`;
}
function renderResult() {
  const panel = $('resultPanel');
  if (state.phase !== 'result' || !state.result) {
    panel.classList.add('hidden');
    panel.innerHTML = '';
    return;
  }
  const result = state.result;
  panel.innerHTML = '';
  const heading = document.createElement('h2');
  heading.textContent = result.title;
  const text = document.createElement('p');
  text.textContent = result.text;
  const imposterLine = document.createElement('p');
  const imposter = playerById(result.imposterId);
  imposterLine.innerHTML = `Imposter: <strong>${escapeHtml(result.imposterName)}</strong> ${imposter ? `<span style="color:${imposter.color}">●</span>` : ''}`;
  const words = document.createElement('div');
  words.className = 'result-words';
  words.innerHTML = `<span>Normal word: ${escapeHtml(result.normalWord)} ${escapeHtml(result.normalEmoji)}</span><span>Imposter word: ${escapeHtml(result.imposterWord)} ${escapeHtml(result.imposterEmoji)}</span>`;
  const table = document.createElement('table');
  table.className = 'result-table';
  table.innerHTML = '<thead><tr><th>Player</th><th>Votes</th><th>Round pts</th><th>Total</th></tr></thead>';
  const tbody = document.createElement('tbody');
  (result.ranking.length ? result.ranking.map((id) => playerById(id)).filter(Boolean) : state.players).concat(state.players.filter((p) => !(result.ranking || []).includes(p.id))).forEach((player) => {
    const tr = document.createElement('tr');
    if (player.id === result.imposterId) tr.style.color = '#fda4af';
    tr.innerHTML = `<td>${escapeHtml(player.name)}${player.id === result.imposterId ? ' 🕵️' : ''}</td><td>${result.votesReceived[player.id] || 0}</td><td>+${result.pointsAwarded[player.id] || 0}</td><td>${player.score}</td>`;
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  const note = document.createElement('p');
  note.textContent = 'Points: caught imposter voters +120, imposter 2nd sus bhaye +90, tie bhaye +60, imposter bachyo bhane +150. Stroke gareko sabai lai +10.';
  panel.append(heading, text, imposterLine, words, table, note);
  panel.classList.remove('hidden');
}
function updateButtons() {
  const isHost = state && state.hostId === myId;
  const startBtn = $('startGameBtn');
  const addBotBtn = $('addBotBtn');
  const backBtn = $('backLobbyBtn');
  if (!state) return;
  if (state.phase === 'lobby' || state.phase === 'result') {
    startBtn.classList.remove('hidden');
    startBtn.textContent = state.phase === 'result' ? 'Next Round' : 'Start Game';
    startBtn.disabled = !isHost || state.players.length < 3;
    addBotBtn.classList.toggle('hidden', !isHost);
    addBotBtn.disabled = state.players.length >= 8;
    backBtn.classList.toggle('hidden', !(isHost && state.phase === 'result'));
  } else {
    startBtn.classList.add('hidden');
    addBotBtn.classList.add('hidden');
    backBtn.classList.toggle('hidden', !isHost);
  }
  $('lobbyHint').textContent = state.phase === 'lobby'
    ? isHost ? `Tapai host ho. ${state.players.length}/3 players bhaisake. Start garna 3 jana chahiyo.` : 'Host le start garne parkhnus. Chat + voice bata sathiharu sanga kura garna hos.'
    : state.phase === 'result' ? (isHost ? 'Next round suru gara, athawa bots thapa/test gara.' : 'Host le next round suru garne parkha hola.') : 'Game chaliraheko cha. Chat timi sanga khulla cha.';
  const submit = $('submitVoteBtn');
  const me = myPlayer();
  submit.disabled = !(state.phase === 'discussion' && selectedVoteTarget);
  submit.textContent = me && me.submittedVote ? `Vote Submitted ✓ (${playerById(selectedVoteTarget)?.name || 'vote'}) — change garna card thichera feri submit` : `Submit Vote${selectedVoteTarget ? ` → ${playerById(selectedVoteTarget)?.name || ''}` : ''}`;
  $('clearStrokeBtn').disabled = !localActiveStroke;
  $('replayBtn').disabled = Boolean(replayToken) || !completedStrokes.length || !['discussion', 'result'].includes(state.phase);
}
function updateTimers() {
  if (!state) return;
  const now = Date.now();
  const phaseEnds = state.endsAt ? state.endsAt - now : 0;
  $('phaseTimer').textContent = state.endsAt ? formatTime(phaseEnds) : '--:--';
  if (state.phase === 'word' && myWord) $('wordCountdown').textContent = `Drawing starts in ${Math.max(0, Math.ceil(phaseEnds / 1000))}...`;
  if (state.phase === 'drawing') {
    const turnLeft = state.turnEndsAt ? state.turnEndsAt - now : 0;
    const current = playerById(state.currentPlayerId);
    $('turnTimerText').textContent = current ? `${current.name} turn: ${formatTime(Math.max(0, turnLeft))} • pen uthaye next` : '';
  } else if (state.phase === 'discussion') {
    $('turnTimerText').textContent = 'Vote garna card select garera Submit thichnu hos';
  } else {
    $('turnTimerText').textContent = '';
  }
}
setInterval(updateTimers, 250);

/* ---------- Voice (WebRTC mesh) ---------- */
function setSpeakingClass(playerId, speaking) {
  if (speaking) speakingPlayers.add(playerId); else speakingPlayers.delete(playerId);
  document.querySelectorAll(`[data-speaking-for="${CSS.escape(playerId)}"]`).forEach((node) => node.classList.toggle('speaking', speaking));
}
socket.on('voiceSpeaking', ({ playerId, speaking }) => {
  setSpeakingClass(playerId, speaking);
  if (state) {
    const p = playerById(playerId);
    if (p) p.speaking = speaking;
  }
});
function voiceSupported() {
  return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.RTCPeerConnection);
}
function updateVoiceButtons() {
  $('joinVoiceBtn').classList.toggle('hidden', speakingState.joined);
  $('muteVoiceBtn').classList.toggle('hidden', !speakingState.joined);
  $('leaveVoiceBtn').classList.toggle('hidden', !speakingState.joined);
  $('muteVoiceBtn').textContent = speakingState.muted ? 'Unmute' : 'Mute';
  $('voiceHint').textContent = speakingState.joined
    ? 'Voice active! Sabai sanga bolna milcha. Discussion ma sus player lai pressure dina hos.'
    : 'Voice join garepachi sabai sanga bolna milcha. Mic permission browser le sodhcha. HTTPS / localhost ma ramro sanga chhalcha.';
  if (state) renderPlayers();
}
async function joinVoice() {
  if (!voiceSupported()) {
    showToast('Yo browser ma voice supported chaina, athawa HTTPS/localhost chahiyo.', true);
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    speakingState.stream = stream;
    speakingState.joined = true;
    speakingState.muted = false;
    startSpeakingDetection(stream);
    socket.emit('voiceJoin');
    updateVoiceButtons();
    showToast('Voice join bhayo!');
  } catch (error) {
    console.error(error);
    showToast(error && error.name === 'NotAllowedError' ? 'Mic permission deny bhayo. Browser settings bata allow garnus.' : 'Mic kholna sakiena. HTTPS/localhost bata try garnus.', true);
  }
}
$('joinVoiceBtn').addEventListener('click', joinVoice);
$('leaveVoiceBtn').addEventListener('click', () => cleanupVoice(true));
$('muteVoiceBtn').addEventListener('click', () => {
  if (!speakingState.stream) return;
  speakingState.muted = !speakingState.muted;
  speakingState.stream.getAudioTracks().forEach((track) => { track.enabled = !speakingState.muted; });
  socket.emit('voiceMuted', { muted: speakingState.muted });
  if (speakingState.muted && speakingState.isSpeaking) setSpeaking(false);
  updateVoiceButtons();
});
function startSpeakingDetection(stream) {
  stopSpeakingDetection();
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    speakingState.audioCtx = new AudioContextClass();
    speakingState.source = speakingState.audioCtx.createMediaStreamSource(stream);
    speakingState.analyser = speakingState.audioCtx.createAnalyser();
    speakingState.analyser.fftSize = 512;
    speakingState.source.connect(speakingState.analyser);
    const data = new Uint8Array(speakingState.analyser.fftSize);
    speakingState.timer = setInterval(() => {
      if (!speakingState.analyser) return;
      speakingState.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) { const v = (data[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / data.length);
      const nowSpeaking = speakingState.muted ? false : (speakingState.isSpeaking ? rms > 0.018 : rms > 0.04);
      if (nowSpeaking !== speakingState.isSpeaking) setSpeaking(nowSpeaking);
    }, 180);
  } catch (error) {
    console.warn('Speaking detection unavailable', error);
  }
}
function stopSpeakingDetection() {
  if (speakingState.timer) clearInterval(speakingState.timer);
  speakingState.timer = null;
  if (speakingState.source) { try { speakingState.source.disconnect(); } catch {} }
  if (speakingState.audioCtx) { try { speakingState.audioCtx.close(); } catch {} }
  speakingState.source = null;
  speakingState.analyser = null;
  speakingState.audioCtx = null;
}
function setSpeaking(speaking) {
  speakingState.isSpeaking = speaking;
  setSpeakingClass(myId, speaking);
  socket.emit('voiceSpeaking', { speaking });
}
function cleanupVoice(notifyServer) {
  if (notifyServer && speakingState.joined) socket.emit('voiceLeave');
  stopSpeakingDetection();
  if (speakingState.stream) speakingState.stream.getTracks().forEach((t) => t.stop());
  speakingState.stream = null;
  peerConnections.forEach(({ pc }) => { try { pc.close(); } catch {} });
  peerConnections.clear();
  const box = $('remoteAudioBox');
  box.innerHTML = '';
  speakingState.joined = false;
  speakingState.muted = false;
  speakingState.isSpeaking = false;
  speakingPlayers.clear();
  updateVoiceButtons();
}
function createPeer(remoteId, initiator = false) {
  if (peerConnections.has(remoteId)) return peerConnections.get(remoteId).pc;
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  peerConnections.set(remoteId, { pc });
  if (speakingState.stream) speakingState.stream.getTracks().forEach((track) => pc.addTrack(track, speakingState.stream));
  pc.onicecandidate = (event) => {
    if (event.candidate) socket.emit('voiceSignal', { to: remoteId, data: { type: 'candidate', candidate: event.candidate.toJSON() } });
  };
  pc.ontrack = (event) => {
    let audio = document.querySelector(`audio[data-peer="${CSS.escape(remoteId)}"]`);
    if (!audio) {
      audio = document.createElement('audio');
      audio.dataset.peer = remoteId;
      audio.autoplay = true;
      $('remoteAudioBox').appendChild(audio);
    }
    audio.srcObject = event.streams[0];
    audio.play().catch(() => {});
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) {
      // Keep failed peer object until leave event; browser may recover from disconnect.
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closePeer(remoteId);
    }
  };
  if (initiator) {
    pc.createOffer().then((offer) => pc.setLocalDescription(offer)).then(() => {
      socket.emit('voiceSignal', { to: remoteId, data: { type: 'offer', offer: pc.localDescription } });
    }).catch((error) => console.warn('Offer failed', error));
  }
  return pc;
}
function closePeer(remoteId) {
  const peer = peerConnections.get(remoteId);
  if (peer) { try { peer.pc.close(); } catch {} }
  peerConnections.delete(remoteId);
  document.querySelectorAll(`audio[data-peer="${CSS.escape(remoteId)}"]`).forEach((audio) => audio.remove());
}
socket.on('voiceMembers', ({ ids }) => {
  (ids || []).forEach((id) => { if (id !== myId) createPeer(id, true); });
});
socket.on('voicePeerJoined', () => {
  // New joiner initiates to current members via voiceMembers list; existing members just answer.
});
socket.on('voicePeerLeft', ({ playerId }) => {
  closePeer(playerId);
  setSpeakingClass(playerId, false);
});
socket.on('voiceSignal', async ({ from, data }) => {
  if (!speakingState.joined || !data) return;
  const pc = createPeer(from, false);
  try {
    if (data.type === 'offer') {
      await pc.setRemoteDescription(data.offer);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('voiceSignal', { to: from, data: { type: 'answer', answer: pc.localDescription } });
    } else if (data.type === 'answer') {
      await pc.setRemoteDescription(data.answer);
    } else if (data.type === 'candidate' && data.candidate) {
      await pc.addIceCandidate(data.candidate);
    }
  } catch (error) {
    console.warn('Voice signaling failed', error);
  }
});
updateVoiceButtons();
