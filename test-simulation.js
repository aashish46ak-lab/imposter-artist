const { io } = require('socket.io-client');

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:3000';
const clients = [];
const results = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
  results.push(`PASS ${message}`);
  console.log(`PASS ${message}`);
}
function waitFor(socket, event, predicate, timeoutMs = 30000, label = event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timeout waiting for ${label}`));
    }, timeoutMs);
    function handler(data) {
      let ok = false;
      try { ok = predicate(data); } catch {}
      if (ok) {
        clearTimeout(timer);
        socket.off(event, handler);
        resolve(data);
      }
    }
    socket.on(event, handler);
  });
}
async function connectClient(name) {
  const socket = io(SERVER_URL, { transports: ['websocket', 'polling'], forceNew: true });
  clients.push(socket);
  const info = { socket, name, id: null, code: null, word: null, state: null, drawing: false };
  socket.on('roomUpdated', (state) => {
    info.state = state;
    maybeDraw(info);
  });
  socket.on('yourWord', (word) => { info.word = word; });
  await waitFor(socket, 'connect', () => true, 10000, 'connect');
  return info;
}
async function maybeDraw(info) {
  const state = info.state;
  if (!state || state.phase !== 'drawing' || state.currentPlayerId !== info.id || info.drawing) return;
  info.drawing = true;
  try {
    await new Promise((r) => setTimeout(r, 250));
    if (!info.state || info.state.phase !== 'drawing' || info.state.currentPlayerId !== info.id) return;
    info.socket.emit('drawStart', { x: 0.2, y: 0.3, size: 0.011, color: '#123456' });
    for (const point of [{ x: 0.3, y: 0.35 }, { x: 0.42, y: 0.28 }, { x: 0.55, y: 0.4 }]) {
      info.socket.emit('drawPoint', point);
      await new Promise((r) => setTimeout(r, 90));
    }
    info.socket.emit('drawEnd');
  } finally {
    setTimeout(() => { info.drawing = false; }, 350);
  }
}

(async () => {
  try {
    const host = await connectClient('HostUser');
    const hostJoinPromise = waitFor(host.socket, 'roomJoined', () => true, 10000, 'host roomJoined');
    host.socket.emit('createRoom', { name: host.name });
    const hostJoined = await hostJoinPromise;
    host.id = hostJoined.playerId;
    host.code = hostJoined.code;
    assert(host.code && host.code.length === 4, `host created room ${host.code}`);

    const others = [];
    for (const name of ['PlayerBee', 'PlayerCee', 'PlayerDee']) {
      const client = await connectClient(name);
      others.push(client);
      const joinedPromise = waitFor(client.socket, 'roomJoined', () => true, 10000, `${name} roomJoined`);
      client.socket.emit('joinRoom', { name, code: host.code });
      const joined = await joinedPromise;
      client.id = joined.playerId;
      client.code = joined.code;
    }
    assert(others.every((c) => c.id && c.code === host.code), 'three players joined by room code');

    await waitFor(host.socket, 'roomUpdated', (s) => s.players.length === 4, 10000, '4 players in room');
    assert(true, 'roomUpdated shows 4 players');

    const chatPromise = waitFor(others[0].socket, 'chatMessage', (m) => m.text === 'Hello lobby test', 10000, 'lobby chat');
    host.socket.emit('sendChat', { text: 'Hello lobby test' });
    await chatPromise;
    assert(true, 'lobby text chat relayed');

    const voicePromise = waitFor(others[1].socket, 'voiceSignal', (m) => m.data && m.data.type === 'offer', 10000, 'voice signaling');
    host.socket.emit('voiceSignal', { to: others[1].id, data: { type: 'offer', offer: { type: 'offer', sdp: 'fake-test-offer' } } });
    await voicePromise;
    assert(true, 'voice signaling relayed to target peer');

    host.socket.emit('voiceJoin');
    await waitFor(host.socket, 'roomUpdated', (s) => s.players.some((p) => p.id === host.id && p.inVoice), 10000, 'host voice joined');
    host.socket.emit('cameraState', { on: true });
    await waitFor(host.socket, 'roomUpdated', (s) => s.players.some((p) => p.id === host.id && p.cameraOn), 10000, 'host camera on');
    assert(true, 'camera-on state syncs to room');

    host.socket.emit('startGame');
    await waitFor(host.socket, 'yourWord', () => true, 10000, 'host word');
    await Promise.all(others.map((c) => waitFor(c.socket, 'yourWord', () => true, 5000, `${c.name} word`)));
    const everyone = [host, ...others];
    const imposters = everyone.filter((c) => c.word && c.word.isImposter);
    assert(imposters.length === 1, 'exactly one imposter received a word');
    assert(new Set(everyone.map((c) => c.word.word)).size === 2, 'normal and imposter words are different but paired');

    const discussionPromise = waitFor(host.socket, 'roomUpdated', (s) => s.phase === 'discussion', 40000, 'discussion phase');
    await waitFor(host.socket, 'roomUpdated', (s) => s.phase === 'drawing', 15000, 'drawing phase');
    assert(true, 'word reveal finished and drawing phase started (turn-based strokes in progress)');
    const discussion = await discussionPromise;
    assert(discussion.strokes.length >= 4, `drawing produced ${discussion.strokes.length} completed strokes on shared canvas`);
    assert(discussion.strokes.some((s) => s.color === '#123456'), 'custom pencil color from client is saved on strokes');
    assert(discussion.endsAt, 'discussion timer set');

    const imposter = imposters[0];
    everyone.forEach((client) => client.socket.emit('submitVote', { targetId: imposter.id }));
    const resultState = await waitFor(host.socket, 'roomUpdated', (s) => s.phase === 'result' && s.result, 20000, 'result phase');
    assert(resultState.result.imposterId === imposter.id, 'result reveals correct imposter');
    assert(resultState.result.normalWord && resultState.result.imposterWord, 'result reveals both words');
    assert(resultState.result.title.includes('CAUGHT'), `scoring title is caught: ${resultState.result.title}`);
    const imposterPlayer = resultState.players.find((p) => p.id === imposter.id);
    assert(imposterPlayer.score < 50, `caught imposter gets no escape points (score ${imposterPlayer.score})`);
    const voter = everyone.find((c) => c.id !== imposter.id);
    const voterPlayer = resultState.players.find((p) => p.id === voter.id);
    assert(voterPlayer.score >= 120, `correct voter gets caught points (score ${voterPlayer.score})`);

    console.log('\nAll simulation checks passed:');
    results.forEach((line) => console.log(`- ${line}`));
  } finally {
    clients.forEach((socket) => socket.disconnect());
  }
})().catch((error) => {
  console.error(`\nFAIL ${error.message}`);
  clients.forEach((socket) => socket.disconnect());
  process.exit(1);
});
