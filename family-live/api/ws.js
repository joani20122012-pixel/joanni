// 우리 가족 게임마을: 방 하나에 최대 10명을 이어 주는 서버.
// 서버가 여러 대로 나뉠 수 있어서, 방이 없는 서버에 닿은 휴대폰은 다시 연결해 방을 찾아가요.
// 이름과 점수는 메모리에만 두고 어디에도 저장하지 않아요.
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const MAX = 10, GAMES = { escape: 95, run: 45, sushi: 50, memory: 95 }, PRIZE = [5, 3, 2];
const rooms = new Map();
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);
const num = (v, a, b) => Math.min(b, Math.max(a, Number.isFinite(+v) ? +v : 0));
const put = (ws, m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
const on = r => [...r.players.values()].filter(p => p.ws);
const all = (r, m) => { const s = JSON.stringify(m); for (const p of on(r)) if (p.ws.readyState === 1) p.ws.send(s); };

function roster(r) {
  all(r, { k: 'room', code: r.code, leader: r.leader, phase: r.phase, g: r.g, ids: r.ids, result: r.result,
    players: [...r.players.values()].map(p => ({ id: p.id, name: p.name, av: p.av, pts: p.pts, on: !!p.ws })) });
}
function newRoom(code) {
  const r = { code, players: new Map(), leader: null, phase: 'lobby', g: null, ids: [], live: {}, done: {}, result: null };
  rooms.set(code, r); return r;
}
function freeCode() { let c; do c = String(10000 + Math.floor(Math.random() * 90000)); while (rooms.has(c)); return c; }

function start(r, g) {
  const ids = on(r).map(p => p.id);
  if (r.phase === 'play' || !Object.hasOwn(GAMES, g) || ids.length < 2) return;
  Object.assign(r, { phase: 'play', g, ids, live: {}, done: {}, result: null });
  roster(r);
  all(r, { k: 'go', g, ids, seed: Math.floor(Math.random() * 2 ** 31), sec: GAMES[g] });
  clearTimeout(r.end); r.end = setTimeout(() => finish(r), (GAMES[g] + 6) * 1000);
}
function check(r) { if (r.phase === 'play' && r.ids.every(id => r.done[id] || !r.players.get(id)?.ws)) finish(r); }
function finish(r) {
  if (r.phase !== 'play') return;
  clearTimeout(r.end);
  const list = r.ids.filter(id => r.players.has(id)).map(id => ({ id, ...(r.done[id] || r.live[id] || { s: 0, t: '-' }) })).sort((a, b) => b.s - a.s);
  r.result = list.map(x => {
    const place = 1 + list.filter(y => y.s > x.s).length, win = PRIZE[place - 1] || 1;
    r.players.get(x.id).pts += win;
    return { id: x.id, t: x.t, place, win };
  });
  r.phase = 'result'; roster(r);
}
function flush(r) {
  if (r.tick) return;
  r.tick = setTimeout(() => { r.tick = 0; if (r.phase === 'play') all(r, { k: 'live', live: { ...r.live, ...r.done } }); }, 120);
}
function drop(r, p, ws) {
  if (p.ws !== ws) return;
  p.ws = null; roster(r); 
  // 잠깐 끊긴 사람은 기다려 주고, 오래 비면 방장을 넘겨요
  setTimeout(() => {
    if (p.ws || rooms.get(r.code) !== r) return;
    if (r.leader === p.id && on(r)[0]) r.leader = on(r)[0].id;
    check(r); roster(r);
  }, 8000);
  setTimeout(() => {
    if (!p.ws && r.players.get(p.id) === p) { r.players.delete(p.id); roster(r); }
    if (!r.players.size && rooms.get(r.code) === r) rooms.delete(r.code);
  }, 10 * 60e3);
}

const server = createServer((q, s) => { s.setHeader('content-type', 'text/plain'); s.end('ok'); });
const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on('connection', ws => {
  let r, p, n = 0;
  const reset = setInterval(() => { n = 0; }, 1000);
  ws.on('error', () => {});
  ws.on('close', () => { clearInterval(reset); if (r && p) drop(r, p, ws); });
  ws.on('message', d => {
    if (++n > 40) return;
    let m; try { m = JSON.parse(d); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.k === 'ping') return put(ws, { k: 'pong' });
    if (m.k === 'hi' && !p) {
      const id = str(m.id, 40), name = str(m.name, 8), code = str(m.room, 5);
      if (id.length < 8 || !name) return put(ws, { k: 'no', why: 'name' });
      if (m.create) r = newRoom(freeCode());
      else if (/^\d{5}$/.test(code)) r = rooms.get(code) || (m.make ? newRoom(code) : null);
      if (!r) return put(ws, { k: 'no', why: 'room' });
      p = r.players.get(id);
      if (!p) {
        if (r.players.size >= MAX) { const gone = [...r.players.values()].find(x => !x.ws); if (gone) r.players.delete(gone.id); }
        if (r.players.size >= MAX) { r = p = null; return put(ws, { k: 'no', why: 'full' }); }
        p = { id, pts: m.resume ? num(m.pts, 0, 9999) | 0 : 0 }; r.players.set(id, p);
      }
      const old = p.ws;
      p.name = name; p.av = num(m.av, 0, 7) | 0; p.ws = ws; if (old && old !== ws) old.close(4001);
      if (!r.leader || !r.players.has(r.leader)) r.leader = id;
      return roster(r);
    }
    if (!p || p.ws !== ws) return;
    const boss = r.leader === p.id;
    if (m.k === 'start' && boss) start(r, m.g);
    else if (m.k === 'lobby' && boss && r.phase === 'result') { r.phase = 'lobby'; r.result = null; roster(r); }
    else if (m.k === 'stop' && boss && r.phase === 'play') finish(r);
    else if ((m.k === 'live' || m.k === 'done') && r.phase === 'play' && m.g === r.g && r.ids.includes(p.id) && !r.done[p.id]) {
      const v = { s: num(m.s, 0, 1e6), t: str(m.t, 12), y: num(m.y, 0, 400) };
      if (m.k === 'done') { r.done[p.id] = { ...v, end: 1 }; flush(r); check(r); } else { r.live[p.id] = v; flush(r); }
    } else if (m.k === 'kick' && boss && m.id !== p.id && r.players.has(m.id)) {
      const x = r.players.get(m.id); r.players.delete(m.id); put(x.ws, { k: 'no', why: 'kick' }); x.ws?.close(4002); x.ws = null; check(r); roster(r);
    } else if (m.k === 'bye') {
      r.players.delete(p.id); p.ws = null;
      if (r.leader === p.id) r.leader = on(r)[0]?.id ?? null;
      if (!r.players.size) rooms.delete(r.code); else { check(r); roster(r); }
      ws.close(1000);
    }
  });
});
export default server;
