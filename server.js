const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: true },
  maxHttpBufferSize: 1e6,
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const WORD_SECONDS = intEnv('WORD_SECONDS', 6);
const DRAW_SECONDS = intEnv('DRAW_SECONDS', 130);
const DISCUSSION_SECONDS = intEnv('DISCUSSION_SECONDS', 60);
const TURN_SECONDS = intEnv('TURN_SECONDS', 20);
const MAX_PLAYERS = 8;
const MIN_PLAYERS = 3;

const COLORS = ['#ff5d8f', '#20c997', '#ffb703', '#8b5cf6', '#ef476f', '#118ab2', '#06d6a0', '#f78c6b'];
const BOT_NAMES = ['Bot Rina', 'Bot Sujan', 'Bot Maya', 'Bot Alex', 'Bot Nima', 'Bot Sara', 'Bot Bibek', 'Bot Tara'];

// [normalWord, normalEmoji, imposterWord, imposterEmoji] -- imposter word is related, but visibly different.
const WORD_PAIRS = [
  ['Piggy Bank', '🐷', 'Bank Robbery', '🦹'],
  ['Birthday Cake', '🎂', 'Wedding Cake', '💍'],
  ['Cat', '🐱', 'Dog', '🐶'],
  ['Pizza', '🍕', 'Burger', '🍔'],
  ['Elephant', '🐘', 'Mouse', '🐭'],
  ['Umbrella', '☂️', 'Raincoat', '🧥'],
  ['Bicycle', '🚲', 'Motorcycle', '🏍️'],
  ['Guitar', '🎸', 'Violin', '🎻'],
  ['Snowman', '⛄', 'Santa Claus', '🎅'],
  ['Pirate Ship', '🏴‍☠️', 'Cruise Ship', '🚢'],
  ['Castle', '🏰', 'Sandcastle', '🏖️'],
  ['Robot', '🤖', 'Astronaut', '👨‍🚀'],
  ['Dragon', '🐉', 'Dinosaur', '🦖'],
  ['Christmas Tree', '🎄', 'Palm Tree', '🌴'],
  ['Hot Air Balloon', '🎈', 'Parachute', '🪂'],
  ['Lighthouse', '🗼', 'Rocket', '🚀'],
  ['Mermaid', '🧜', 'Shark', '🦈'],
  ['Coffee Cup', '☕', 'Teapot', '🫖'],
  ['Sunflower', '🌻', 'Tulip', '🌷'],
  ['Kangaroo', '🦘', 'Koala', '🐨'],
  ['Penguin', '🐧', 'Polar Bear', '🐻‍❄️'],
  ['Fire Truck', '🚒', 'Police Car', '🚓'],
  ['School Bus', '🚌', 'Double Decker Bus', '🚍'],
  ['Golden Trophy', '🏆', 'Silver Medal', '🥈'],
  ['Haunted House', '🏚️', 'Gingerbread House', '🏠'],
  ['Firework', '🎆', 'Space Rocket', '🚀'],
  ['Deep Sea Diver', '🤿', 'Lifeguard', '🛟'],
  ['Cowboy', '🤠', 'Knight', '🛡️'],
  ['Fairy', '🧚', 'Butterfly', '🦋'],
  ['Monkey', '🐵', 'Gorilla', '🦍'],
  ['Train', '🚆', 'Subway', '🚇'],
  ['Ice Cream', '🍦', 'Popsicle', '🍭'],
  ['Snowboard', '🏂', 'Skateboard', '🛹'],
  ['Tent', '⛺', 'House', '🏠'],
];

const rooms = new Map();

function intEnv(name, fallback) {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
function cleanName(value) {
  const clean = String(value || '').replace(/[<>&"']/g, '').trim().replace(/\s+/g, ' ').slice(0, 16);
  return clean || 'Player';
}
function cleanText(value) {
  return String(value || '').replace(/[<>&"']/g, '').trim().replace(/\s+/g, ' ').slice(0, 300);
}
function cleanCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}
function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(1, Math.max(0, n));
}
function cleanColor(value, fallback) {
  const color = String(value || '').trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(color) ? color : fallback;
}
function nearestPenSize(value) {
  const allowed = [0.006, 0.011, 0.018];
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.011;
  return allowed.reduce((best, size) => (Math.abs(size - n) < Math.abs(best - n) ? size : best), allowed[1]);
}
function nextColor(room) {
  const used = new Set(room.players.map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[room.players.length % COLORS.length];
}
function makePlayer(socketId, name, isBot = false) {
  return {
    id: socketId,
    name,
    color: '',
    score: 0,
    isBot,
    inVoice: false,
    cameraOn: false,
    voiceMuted: false,
    speaking: false,
  };
}
function getPlayer(room, id) {
  return room.players.find((p) => p.id === id) || null;
}
function voteCounts(room) {
  const counts = {};
  room.players.forEach((p) => { counts[p.id] = 0; });
  Object.values(room.votes || {}).forEach((targetId) => {
    if (counts[targetId] !== undefined) counts[targetId] += 1;
  });
  return counts;
}
function currentPlayer(room) {
  return room.players[room.currentTurnIndex] || null;
}
function publicState(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    round: room.round,
    endsAt: room.endsAt,
    turnEndsAt: room.phase === 'drawing' ? room.turnEndsAt : null,
    currentPlayerId: room.phase === 'drawing' && currentPlayer(room) ? currentPlayer(room).id : null,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      score: p.score,
      isBot: p.isBot,
      inVoice: p.inVoice,
      cameraOn: Boolean(p.cameraOn),
      voiceMuted: p.voiceMuted,
      speaking: p.speaking,
      voteCount: voteCounts(room)[p.id] || 0,
      strokeCount: room.strokes.filter((s) => s.playerId === p.id).length,
      submittedVote: Boolean(room.votes && Object.prototype.hasOwnProperty.call(room.votes, p.id)),
    })),
    strokes: room.strokes,
    currentStroke: room.currentStroke,
    chat: room.chat.slice(-100),
    submittedCount: Object.keys(room.votes || {}).length,
    participantCount: (room.participants || []).length,
    result: room.phase === 'result' ? room.result : null,
    config: { wordSeconds: WORD_SECONDS, drawSeconds: DRAW_SECONDS, discussionSeconds: DISCUSSION_SECONDS, turnSeconds: TURN_SECONDS },
  };
}
function emitRoom(room) {
  io.to(room.code).emit('roomUpdated', publicState(room));
}
function clearTimer(room, key) {
  if (room[key]) {
    clearTimeout(room[key]);
    clearInterval(room[key]);
    room[key] = null;
  }
}
function clearGameTimers(room) {
  ['phaseTimer', 'drawTimer', 'turnTimer', 'botTimer', 'botInterval'].forEach((key) => clearTimer(room, key));
  (room.extraTimers || []).forEach((t) => { clearTimeout(t); clearInterval(t); });
  room.extraTimers = [];
}
function later(room, ms, fn) {
  const timer = setTimeout(fn, ms);
  room.extraTimers.push(timer);
  return timer;
}
function systemChat(room, text) {
  addChat(room, null, text, true);
}
function addChat(room, player, text, isSystem = false) {
  const message = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    playerId: player ? player.id : 'system',
    name: player ? player.name : 'System',
    color: player ? player.color : '#94a3b8',
    isBot: player ? player.isBot : false,
    text: cleanText(text),
    isSystem,
    ts: Date.now(),
  };
  if (!message.text) return null;
  room.chat.push(message);
  if (room.chat.length > 140) room.chat.splice(0, room.chat.length - 140);
  io.to(room.code).emit('chatMessage', message);
  return message;
}
function finalizeCurrentStroke(room, broadcast = true) {
  if (!room.currentStroke || !room.currentStroke.points.length) {
    room.currentStroke = null;
    return null;
  }
  const stroke = {
    playerId: room.currentStroke.playerId,
    color: room.currentStroke.color,
    size: room.currentStroke.size,
    points: room.currentStroke.points.slice(),
  };
  room.strokes.push(stroke);
  room.currentStroke = null;
  if (broadcast) io.to(room.code).emit('strokeEnd', { stroke });
  return stroke;
}
function startCurrentTurn(room) {
  if (room.phase !== 'drawing') return;
  clearTimer(room, 'turnTimer');
  clearTimer(room, 'botTimer');
  clearTimer(room, 'botInterval');
  const player = currentPlayer(room);
  if (!player) return;
  const now = Date.now();
  if (now >= room.endsAt) {
    finishDrawing(room);
    return;
  }
  room.turnEndsAt = Math.min(now + TURN_SECONDS * 1000, room.endsAt);
  emitRoom(room);
  if (player.isBot) {
    room.botTimer = setTimeout(() => botDraw(room, player), 750);
  } else {
    room.turnTimer = setTimeout(() => {
      finalizeCurrentStroke(room, true);
      advanceTurn(room);
    }, Math.max(300, room.turnEndsAt - now));
  }
}
function advanceTurn(room) {
  if (room.phase !== 'drawing') return;
  if (Date.now() >= room.endsAt) {
    finishDrawing(room);
    return;
  }
  room.currentTurnIndex = (room.currentTurnIndex + 1) % Math.max(1, room.players.length);
  startCurrentTurn(room);
}
function botPoints(room, player) {
  const seed = room.strokes.length + Math.floor(Math.random() * 1000);
  const cx = 0.35 + ((seed * 37) % 30) / 100;
  const cy = 0.35 + ((seed * 53) % 30) / 100;
  const kind = seed % 4;
  const points = [];
  if (kind === 0) {
    for (let i = 0; i <= 18; i += 1) {
      const a = (i / 18) * Math.PI * 2;
      points.push({ x: cx + Math.cos(a) * 0.16, y: cy + Math.sin(a) * 0.12 });
    }
  } else if (kind === 1) {
    for (let i = 0; i < 16; i += 1) points.push({ x: 0.2 + (i / 15) * 0.6, y: cy + (((i * 37 + seed) % 20) - 10) / 140 });
  } else if (kind === 2) {
    for (let i = 0; i < 15; i += 1) points.push({ x: cx - 0.16 + (i / 14) * 0.32, y: cy - 0.12 + (i % 2 ? 0.2 : 0) });
  } else {
    for (let i = 0; i < 18; i += 1) points.push({ x: 0.25 + (i / 17) * 0.5, y: cy + Math.sin(i * 0.9 + seed) * 0.08 });
  }
  return points.map((p) => ({ x: Math.min(0.96, Math.max(0.04, p.x)), y: Math.min(0.94, Math.max(0.06, p.y)) }));
}
function botDraw(room, player) {
  if (room.phase !== 'drawing' || !currentPlayer(room) || currentPlayer(room).id !== player.id) return;
  const points = botPoints(room, player);
  room.currentStroke = { playerId: player.id, color: player.color, size: 0.011, points: [points[0]] };
  io.to(room.code).emit('strokeStart', { ...room.currentStroke });
  let index = 1;
  room.botInterval = setInterval(() => {
    if (room.phase !== 'drawing' || !room.currentStroke) {
      clearInterval(room.botInterval);
      room.botInterval = null;
      return;
    }
    if (index >= points.length) {
      clearInterval(room.botInterval);
      room.botInterval = null;
      finalizeCurrentStroke(room, true);
      advanceTurn(room);
      return;
    }
    const point = points[index];
    index += 1;
    room.currentStroke.points.push(point);
    io.to(room.code).emit('strokePoint', { playerId: player.id, point });
  }, 130);
}
function beginDrawing(room) {
  room.phase = 'drawing';
  room.strokes = [];
  room.currentStroke = null;
  room.votes = {};
  room.endsAt = Date.now() + DRAW_SECONDS * 1000;
  room.currentTurnIndex = room.players.length ? Math.floor(Math.random() * room.players.length) : 0;
  clearTimer(room, 'drawTimer');
  room.drawTimer = setTimeout(() => finishDrawing(room), DRAW_SECONDS * 1000 + 100);
  systemChat(room, `Drawing started! One stroke per turn. Pen up = next player's turn.`);
  emitRoom(room);
  startCurrentTurn(room);
}
function finishDrawing(room) {
  if (room.phase !== 'drawing') return;
  clearTimer(room, 'drawTimer');
  clearTimer(room, 'turnTimer');
  clearTimer(room, 'botTimer');
  clearTimer(room, 'botInterval');
  finalizeCurrentStroke(room, true);
  room.phase = 'discussion';
  room.votes = {};
  room.endsAt = Date.now() + DISCUSSION_SECONDS * 1000;
  clearTimer(room, 'phaseTimer');
  room.phaseTimer = setTimeout(() => finishVoting(room), DISCUSSION_SECONDS * 1000 + 100);
  systemChat(room, 'Discussion & voting started! Who drew the suspicious part?');
  emitRoom(room);
  scheduleBotsDiscussion(room);
}
function scheduleBotsDiscussion(room) {
  const lines = [
    'Ek janako stroke ta ali sus lagyo hai...',
    'Mero part ta thikei thyo ni!',
    'Yo ta clear suspicious dekhincha!',
    'Wait, tyo part koryo hau?',
    'Malae ta yo drawing le confuse garyo.',
    'Hai, kasle tyo thapyo?',
  ];
  room.players.filter((p) => p.isBot).forEach((bot, index) => {
    later(room, 2500 + index * 3500 + Math.random() * 2000, () => {
      if (room.phase === 'discussion') addChat(room, bot, lines[Math.floor(Math.random() * lines.length)]);
    });
    later(room, 7000 + index * 2500 + Math.random() * 4000, () => {
      if (room.phase !== 'discussion') return;
      const targets = room.players.filter((p) => p.id !== bot.id && room.participants.includes(p.id));
      if (targets.length) room.votes[bot.id] = targets[Math.floor(Math.random() * targets.length)].id;
      emitRoom(room);
      checkAllVoted(room);
    });
  });
}
function finishVoting(room) {
  if (room.phase !== 'discussion') return;
  clearGameTimers(room);
  const counts = voteCounts(room);
  const participants = room.participants.length ? room.participants : room.players.map((p) => p.id);
  const counted = participants.map((id) => ({ id, votes: counts[id] || 0 }));
  const maxVotes = Math.max(0, ...counted.map((x) => x.votes));
  const distinct = [...new Set(counted.map((x) => x.votes))].sort((a, b) => b - a);
  const imposterVotes = counts[room.imposterId] || 0;
  const topIds = counted.filter((x) => x.votes === maxVotes && maxVotes > 0).map((x) => x.id);
  const isSoleTop = topIds.length === 1 && topIds[0] === room.imposterId;
  const isTiedTop = topIds.length > 1 && topIds.includes(room.imposterId);
  const isSecond = !isSoleTop && !isTiedTop && distinct.length > 1 && imposterVotes === distinct[1] && imposterVotes > 0;
  const points = {};
  room.players.forEach((p) => { points[p.id] = 0; });
  participants.forEach((id) => {
    if (room.strokes.some((s) => s.playerId === id)) points[id] += 10;
  });
  let title = 'IMPOSTER ESCAPED!';
  let text = 'Imposter le sabailai dhoka diyo.';
  if (isSoleTop) {
    title = 'IMPOSTER CAUGHT!';
    text = 'Sabai ko vote imposter ma gayo. Imposter samatiyo!';
    Object.entries(room.votes).forEach(([voterId, targetId]) => {
      if (targetId === room.imposterId) points[voterId] += 120;
    });
  } else if (isTiedTop) {
    title = 'IMPOSTER HALF-CAUGHT!';
    text = 'Imposter top vote ma tie bhayo. Adha point duitai paksha lai.';
    points[room.imposterId] += 60;
    Object.entries(room.votes).forEach(([voterId, targetId]) => {
      if (targetId === room.imposterId) points[voterId] += 60;
    });
  } else if (isSecond) {
    title = 'IMPOSTER 2ND SUSPECT!';
    text = 'Imposter 2nd highest vote payo. Najik najik samatine wala thiyo!';
    points[room.imposterId] += 90;
    Object.entries(room.votes).forEach(([voterId, targetId]) => {
      if (targetId === room.imposterId) points[voterId] += 50;
    });
  } else {
    points[room.imposterId] += 150;
    Object.entries(room.votes).forEach(([voterId, targetId]) => {
      if (targetId === room.imposterId) points[voterId] += 25;
    });
  }
  room.players.forEach((p) => { p.score += points[p.id] || 0; });
  const imposter = getPlayer(room, room.imposterId);
  room.result = {
    title,
    text,
    imposterId: room.imposterId,
    imposterName: imposter ? imposter.name : 'Unknown',
    normalWord: room.pair[0],
    normalEmoji: room.pair[1],
    imposterWord: room.pair[2],
    imposterEmoji: room.pair[3],
    votesReceived: counts,
    pointsAwarded: points,
    votesByPlayer: { ...room.votes },
    ranking: counted.slice().sort((a, b) => b.votes - a.votes).map((x) => x.id),
  };
  room.phase = 'result';
  room.endsAt = null;
  room.turnEndsAt = null;
  systemChat(room, `${title} Imposter was ${room.result.imposterName}. Normal word: ${room.pair[0]}. Imposter word: ${room.pair[2]}.`);
  emitRoom(room);
}
function checkAllVoted(room) {
  if (room.phase !== 'discussion') return;
  const participants = (room.participants || []).filter((id) => getPlayer(room, id) && !getPlayer(room, id).isBot);
  // Bots vote on timers; humans finishing early will finish after bots have voted.
  const allPlayers = room.participants || [];
  const everyone = allPlayers.every((id) => Object.prototype.hasOwnProperty.call(room.votes, id));
  if (everyone && participants.length) {
    clearTimer(room, 'phaseTimer');
    room.phaseTimer = setTimeout(() => finishVoting(room), 900);
  }
}
function startGame(room) {
  clearGameTimers(room);
  room.round += 1;
  room.strokes = [];
  room.currentStroke = null;
  room.votes = {};
  room.result = null;
  room.participants = room.players.map((p) => p.id);
  let pairIndex = Math.floor(Math.random() * WORD_PAIRS.length);
  if (WORD_PAIRS.length > 1) {
    while (pairIndex === room.lastPairIndex) pairIndex = Math.floor(Math.random() * WORD_PAIRS.length);
  }
  room.lastPairIndex = pairIndex;
  room.pair = WORD_PAIRS[pairIndex];
  const imposter = room.players[Math.floor(Math.random() * room.players.length)];
  room.imposterId = imposter.id;
  room.phase = 'word';
  room.endsAt = Date.now() + WORD_SECONDS * 1000;
  room.players.forEach((p) => {
    if (p.isBot) return;
    const isImposter = p.id === room.imposterId;
    io.to(p.id).emit('yourWord', {
      word: isImposter ? room.pair[2] : room.pair[0],
      emoji: isImposter ? room.pair[3] : room.pair[1],
      isImposter,
      round: room.round,
    });
  });
  systemChat(room, `Round ${room.round} started! Check your secret word.`);
  emitRoom(room);
  room.phaseTimer = setTimeout(() => beginDrawing(room), WORD_SECONDS * 1000);
}
function leaveCurrentRoom(socket, reason = 'left') {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.data.roomCode = null;
  if (!room) return;
  const player = getPlayer(room, socket.id);
  const wasInVoice = player && player.inVoice;
  const wasHost = room.hostId === socket.id;
  const wasCurrentTurn = room.phase === 'drawing' && currentPlayer(room) && currentPlayer(room).id === socket.id;
  const playerIndex = room.players.findIndex((p) => p.id === socket.id);
  if (player && wasCurrentTurn) finalizeCurrentStroke(room, true);
  if (player) delete room.votes[socket.id];
  room.players = room.players.filter((p) => p.id !== socket.id);
  room.participants = (room.participants || []).filter((id) => id !== socket.id);
  if (wasInVoice) io.to(room.code).emit('voicePeerLeft', { playerId: socket.id });
  if (!room.players.some((p) => !p.isBot)) {
    clearGameTimers(room);
    rooms.delete(code);
    return;
  }
  if (wasHost) {
    const nextHost = room.players.find((p) => !p.isBot) || room.players[0];
    room.hostId = nextHost.id;
  }
  if (room.phase === 'drawing' && room.players.length >= MIN_PLAYERS) {
    if (playerIndex >= 0 && playerIndex < room.currentTurnIndex) room.currentTurnIndex -= 1;
    if (room.currentTurnIndex >= room.players.length) room.currentTurnIndex = 0;
    if (wasCurrentTurn) startCurrentTurn(room);
    else emitRoom(room);
  } else if (room.phase === 'drawing' && room.players.length < MIN_PLAYERS) {
    clearGameTimers(room);
    room.phase = 'lobby';
    room.currentStroke = null;
    room.endsAt = null;
    systemChat(room, 'Not enough players. Back to lobby.');
    emitRoom(room);
  } else {
    emitRoom(room);
  }
  if (player) systemChat(room, `${player.name} ${reason} the room.`);
}
function addBotToRoom(room) {
  const usedNames = new Set(room.players.map((p) => p.name));
  const name = BOT_NAMES.find((n) => !usedNames.has(n)) || `Bot ${room.players.length + 1}`;
  const bot = makePlayer(`bot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name, true);
  bot.color = nextColor(room);
  room.players.push(bot);
  return bot;
}

app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/socket.io/')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

io.on('connection', (socket) => {
  socket.on('createRoom', ({ name } = {}) => {
    leaveCurrentRoom(socket, 'left');
    const code = makeCode();
    const player = makePlayer(socket.id, cleanName(name));
    const room = {
      code,
      hostId: socket.id,
      players: [player],
      phase: 'lobby',
      round: 0,
      strokes: [],
      currentStroke: null,
      votes: {},
      chat: [],
      pair: null,
      imposterId: null,
      participants: [],
      currentTurnIndex: 0,
      endsAt: null,
      turnEndsAt: null,
      result: null,
      lastPairIndex: -1,
      timers: {},
      phaseTimer: null,
      drawTimer: null,
      turnTimer: null,
      botTimer: null,
      botInterval: null,
      extraTimers: [],
    };
    player.color = nextColor(room);
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.emit('roomJoined', { code, playerId: socket.id, state: publicState(room) });
    systemChat(room, `${player.name} created the room. Share the link and invite friends!`);
    later(room, 400, () => addChat(room, null, 'Lobby chat is open. Host can add bots for testing if needed.'));
  });

  socket.on('joinRoom', ({ name, code } = {}) => {
    const clean = cleanCode(code);
    const room = rooms.get(clean);
    if (!room) {
      socket.emit('roomError', 'Room not found. Check the code or invite link.');
      return;
    }
    if (room.players.length >= MAX_PLAYERS) {
      socket.emit('roomError', 'This room is full (max 8 players).');
      return;
    }
    if (!['lobby', 'result'].includes(room.phase)) {
      socket.emit('roomError', 'Game is already in progress. Wait for next round in the lobby.');
      return;
    }
    leaveCurrentRoom(socket, 'left');
    let displayName = cleanName(name);
    if (room.players.some((p) => p.name.toLowerCase() === displayName.toLowerCase())) {
      displayName = `${displayName} ${room.players.length + 1}`.slice(0, 16);
    }
    const player = makePlayer(socket.id, displayName);
    player.color = nextColor(room);
    room.players.push(player);
    socket.join(clean);
    socket.data.roomCode = clean;
    socket.emit('roomJoined', { code: clean, playerId: socket.id, state: publicState(room) });
    systemChat(room, `${player.name} joined the room.`);
    emitRoom(room);
  });

  socket.on('leaveRoom', () => {
    leaveCurrentRoom(socket, 'left');
    socket.leave(socket.data.roomCode || '');
    socket.emit('roomLeft');
  });

  socket.on('sendChat', ({ text } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room) return;
    const player = getPlayer(room, socket.id);
    if (player) addChat(room, player, text);
  });

  socket.on('addBot', () => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || room.hostId !== socket.id || !['lobby', 'result'].includes(room.phase)) return;
    if (room.players.length >= MAX_PLAYERS) {
      socket.emit('toast', 'Room is full.');
      return;
    }
    const bot = addBotToRoom(room);
    systemChat(room, `${bot.name} joined as a test bot.`);
    emitRoom(room);
  });

  socket.on('removeBot', ({ playerId } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || room.hostId !== socket.id || !['lobby', 'result'].includes(room.phase)) return;
    room.players = room.players.filter((p) => !(p.isBot && p.id === playerId));
    emitRoom(room);
  });

  socket.on('startGame', () => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || room.hostId !== socket.id) return;
    if (!['lobby', 'result'].includes(room.phase)) return;
    if (room.players.length < MIN_PLAYERS) {
      socket.emit('toast', `Need at least ${MIN_PLAYERS} players. Add friends or bots.`);
      return;
    }
    startGame(room);
  });

  socket.on('backToLobby', () => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || room.hostId !== socket.id) return;
    clearGameTimers(room);
    room.phase = 'lobby';
    room.strokes = [];
    room.currentStroke = null;
    room.votes = {};
    room.result = null;
    room.endsAt = null;
    room.turnEndsAt = null;
    systemChat(room, 'Back to lobby.');
    emitRoom(room);
  });

  socket.on('drawStart', ({ x, y, size, color } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || room.phase !== 'drawing') return;
    const current = currentPlayer(room);
    if (!current || current.id !== socket.id || room.currentStroke) return;
    const px = clamp01(x);
    const py = clamp01(y);
    if (px === null || py === null) return;
    room.currentStroke = { playerId: socket.id, color: cleanColor(color, current.color), size: nearestPenSize(size), points: [{ x: px, y: py }] };
    socket.to(room.code).emit('strokeStart', { ...room.currentStroke });
  });

  socket.on('drawPoint', ({ x, y } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || room.phase !== 'drawing' || !room.currentStroke || room.currentStroke.playerId !== socket.id) return;
    if (room.currentStroke.points.length > 6000) return;
    const px = clamp01(x);
    const py = clamp01(y);
    if (px === null || py === null) return;
    const point = { x: px, y: py };
    room.currentStroke.points.push(point);
    socket.to(room.code).emit('strokePoint', { playerId: socket.id, point });
  });

  socket.on('drawEnd', () => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || room.phase !== 'drawing' || !room.currentStroke || room.currentStroke.playerId !== socket.id) return;
    clearTimer(room, 'turnTimer');
    finalizeCurrentStroke(room, true);
    advanceTurn(room);
  });

  socket.on('cancelStroke', () => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || !room.currentStroke || room.currentStroke.playerId !== socket.id) return;
    room.currentStroke = null;
    io.to(room.code).emit('strokeCancelled', { playerId: socket.id });
  });

  socket.on('submitVote', ({ targetId } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || room.phase !== 'discussion') return;
    const voter = getPlayer(room, socket.id);
    const target = getPlayer(room, String(targetId || ''));
    if (!voter || !target || voter.id === target.id) return;
    if (!(room.participants || []).includes(voter.id)) return;
    room.votes[voter.id] = target.id;
    emitRoom(room);
    checkAllVoted(room);
  });

  socket.on('voiceJoin', () => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room) return;
    const player = getPlayer(room, socket.id);
    if (!player) return;
    player.inVoice = true;
    player.voiceMuted = false;
    const ids = room.players.filter((p) => p.isBot === false && p.inVoice && p.id !== socket.id).map((p) => p.id);
    socket.emit('voiceMembers', { ids });
    io.to(room.code).emit('voicePeerJoined', { playerId: socket.id });
    emitRoom(room);
  });
  socket.on('voiceLeave', () => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room) return;
    const player = getPlayer(room, socket.id);
    if (player) {
      player.inVoice = false;
      player.cameraOn = false;
      player.speaking = false;
    }
    io.to(room.code).emit('voicePeerLeft', { playerId: socket.id });
    emitRoom(room);
  });
  socket.on('voiceSignal', ({ to, data } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room || !to || !data) return;
    const target = getPlayer(room, String(to));
    if (!target || target.isBot) return;
    io.to(String(to)).emit('voiceSignal', { from: socket.id, data });
  });
  socket.on('voiceSpeaking', ({ speaking } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room) return;
    const player = getPlayer(room, socket.id);
    if (player) player.speaking = Boolean(speaking);
    socket.to(room.code).emit('voiceSpeaking', { playerId: socket.id, speaking: Boolean(speaking) });
  });
  socket.on('voiceMuted', ({ muted } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room) return;
    const player = getPlayer(room, socket.id);
    if (!player) return;
    player.voiceMuted = Boolean(muted);
    player.speaking = false;
    emitRoom(room);
  });
  socket.on('cameraState', ({ on } = {}) => {
    const room = rooms.get(socket.data.roomCode || '');
    if (!room) return;
    const player = getPlayer(room, socket.id);
    if (!player || player.isBot) return;
    player.cameraOn = Boolean(on) && player.inVoice;
    emitRoom(room);
  });
  socket.on('disconnect', () => leaveCurrentRoom(socket, 'left'));
});

server.listen(PORT, HOST, () => {
  console.log(`Imposter Artist running at http://localhost:${PORT}`);
  Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).forEach((i) => {
    console.log(`LAN: http://${i.address}:${PORT}`);
  });
  console.log(`Config: word=${WORD_SECONDS}s draw=${DRAW_SECONDS}s discussion=${DISCUSSION_SECONDS}s turn=${TURN_SECONDS}s`);
});
