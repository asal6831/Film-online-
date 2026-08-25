require('dotenv').config();

const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const fetch = require('node-fetch');
const { customAlphabet } = require('nanoid');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 4000;
const TMDB_API_KEY = process.env.TMDB_API_KEY || '';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '*')
  .split(',')
  .map((s) => s.trim());

// Room codes: uppercase letters + digits, no ambiguous chars (0/O, 1/I)
const generateRoomId = customAlphabet('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 6);
const ROOM_ID_REGEX = /^[A-Z0-9]{6}$/;

const app = express();
app.use(cors({ origin: ALLOWED_ORIGINS }));
app.use(express.json());

// Serve the frontend as static files (single deploy for both)
app.use(express.static(path.join(__dirname, '..', 'frontend')));

// ---------------------------------------------------------------------------
// In-memory room store.
// rooms: Map<roomId, {
//   id, movie, createdAt,
//   users: Map<socketId, { name, isHost }>,
//   playback: { status: 'paused'|'playing', time: number, updatedAt: number },
//   chatCount: Map<socketId, { count, windowStart }>
// }>
// ---------------------------------------------------------------------------
const rooms = new Map();
const MAX_USERS_PER_ROOM = 2;
const CHAT_RATE_LIMIT = { windowMs: 10_000, maxMessages: 15 };
const MAX_MESSAGE_LENGTH = 500;

function createRoom(movie) {
  let id;
  do {
    id = generateRoomId();
  } while (rooms.has(id));

  const room = {
    id,
    movie: movie || null,
    source: null, // { url, type: 'youtube'|'video' } - the actual legal video to sync
    createdAt: Date.now(),
    users: new Map(),
    playback: { status: 'paused', time: 0, updatedAt: Date.now() },
  };
  rooms.set(id, room);
  return room;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------------------------------------------------------------------------
// REST: create a room (also usable purely over sockets, but a REST endpoint
// lets the frontend generate the invite link before the partner connects)
// ---------------------------------------------------------------------------
app.post('/api/rooms', (req, res) => {
  const { movie } = req.body || {};
  const room = createRoom(movie);
  res.json({ roomId: room.id });
});

app.get('/api/rooms/:id', (req, res) => {
  const id = String(req.params.id || '').toUpperCase();
  if (!ROOM_ID_REGEX.test(id)) return res.status(400).json({ error: 'invalid_room_id' });
  const room = rooms.get(id);
  if (!room) return res.status(404).json({ error: 'not_found' });
  res.json({
    roomId: room.id,
    movie: room.movie,
    userCount: room.users.size,
    full: room.users.size >= MAX_USERS_PER_ROOM,
  });
});

// ---------------------------------------------------------------------------
// REST: TMDB proxy so the API key never reaches the browser
// ---------------------------------------------------------------------------
app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ results: [] });
  if (!TMDB_API_KEY) {
    return res.status(500).json({ error: 'TMDB_API_KEY is not configured on the server' });
  }
  try {
    const url = `https://api.themoviedb.org/3/search/movie?api_key=${TMDB_API_KEY}&language=fa-IR&query=${encodeURIComponent(q)}&include_adult=false`;
    const r = await fetch(url);
    const data = await r.json();
    const results = (data.results || []).map(mapTmdbMovie);
    res.json({ results });
  } catch (err) {
    console.error('TMDB search error:', err.message);
    res.status(502).json({ error: 'search_failed' });
  }
});

app.get('/api/popular', async (req, res) => {
  if (!TMDB_API_KEY) return res.json({ results: [] });
  try {
    const url = `https://api.themoviedb.org/3/movie/popular?api_key=${TMDB_API_KEY}&language=fa-IR&page=1`;
    const r = await fetch(url);
    const data = await r.json();
    res.json({ results: (data.results || []).slice(0, 10).map(mapTmdbMovie) });
  } catch (err) {
    console.error('TMDB popular error:', err.message);
    res.status(502).json({ error: 'popular_failed' });
  }
});

function mapTmdbMovie(m) {
  return {
    id: m.id,
    title: m.title || m.original_title,
    year: (m.release_date || '').slice(0, 4),
    overview: m.overview,
    poster: m.poster_path ? `https://image.tmdb.org/t/p/w500${m.poster_path}` : null,
  };
}

// ---------------------------------------------------------------------------
// Socket.IO real-time layer
// ---------------------------------------------------------------------------
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: ALLOWED_ORIGINS },
});

io.on('connection', (socket) => {
  let currentRoomId = null;

  socket.on('room:join', ({ roomId, name, movie }, callback) => {
    try {
      const id = String(roomId || '').toUpperCase();
      if (!ROOM_ID_REGEX.test(id)) {
        return callback?.({ ok: false, error: 'شناسه اتاق نامعتبر است.' });
      }

      let room = rooms.get(id);
      if (!room) {
        room = createRoom(movie || null);
        // force the requested id if it was pre-generated by /api/rooms
        rooms.delete(room.id);
        room.id = id;
        rooms.set(id, room);
      }

      if (room.users.size >= MAX_USERS_PER_ROOM) {
        return callback?.({ ok: false, error: 'این اتاق پر است (حداکثر ۲ نفر).' });
      }

      const safeName = escapeHtml(String(name || 'مهمان').slice(0, 30));
      room.users.set(socket.id, { name: safeName, isHost: room.users.size === 0 });
      if (movie && !room.movie) room.movie = movie;
      currentRoomId = id;
      socket.join(id);

      callback?.({
        ok: true,
        roomId: id,
        movie: room.movie,
        source: room.source,
        playback: room.playback,
        you: { id: socket.id, name: safeName, isHost: room.users.get(socket.id).isHost },
        peers: [...room.users.entries()]
          .filter(([sid]) => sid !== socket.id)
          .map(([sid, u]) => ({ id: sid, name: u.name })),
      });

      socket.to(id).emit('peer:joined', { id: socket.id, name: safeName });
    } catch (err) {
      console.error('room:join error', err);
      callback?.({ ok: false, error: 'خطای سرور' });
    }
  });

  // ---- Playback sync ----------------------------------------------------
  function relayPlayback(event, payload) {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.playback = {
      status: event === 'play' ? 'playing' : event === 'pause' ? 'paused' : room.playback.status,
      time: typeof payload?.time === 'number' ? payload.time : room.playback.time,
      updatedAt: Date.now(),
    };
    socket.to(currentRoomId).emit('playback:sync', { event, ...payload, from: socket.id });
  }

  socket.on('playback:play', (payload) => relayPlayback('play', payload));
  socket.on('playback:pause', (payload) => relayPlayback('pause', payload));
  socket.on('playback:seek', (payload) => relayPlayback('seek', payload));
  socket.on('playback:buffer', (payload) => relayPlayback('buffer', payload));
  socket.on('playback:quality', (payload) => relayPlayback('quality', payload));

  socket.on('source:set', (source) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    // Basic validation - only allow http(s) URLs
    if (!source || typeof source.url !== 'string' || !/^https?:\/\//i.test(source.url)) return;
    room.source = { url: source.url.slice(0, 1000), type: source.type === 'youtube' ? 'youtube' : 'video' };
    room.playback = { status: 'paused', time: 0, updatedAt: Date.now() };
    io.to(currentRoomId).emit('source:changed', room.source);
  });

  socket.on('movie:set', (movie) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.movie = movie;
    io.to(currentRoomId).emit('movie:changed', movie);
  });

  // ---- Chat with basic rate limiting & XSS protection --------------------
  const chatWindow = { count: 0, start: Date.now() };
  socket.on('chat:message', (text) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;

    const now = Date.now();
    if (now - chatWindow.start > CHAT_RATE_LIMIT.windowMs) {
      chatWindow.start = now;
      chatWindow.count = 0;
    }
    chatWindow.count += 1;
    if (chatWindow.count > CHAT_RATE_LIMIT.maxMessages) return; // silently drop

    const clean = escapeHtml(String(text || '').slice(0, MAX_MESSAGE_LENGTH)).trim();
    if (!clean) return;

    const user = room.users.get(socket.id);
    const message = {
      id: `${socket.id}-${now}`,
      text: clean,
      name: user?.name || 'مهمان',
      from: socket.id,
      time: now,
    };
    io.to(currentRoomId).emit('chat:message', message);
  });

  socket.on('disconnect', () => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.users.delete(socket.id);
    socket.to(currentRoomId).emit('peer:left', { id: socket.id });
    if (room.users.size === 0) {
      // clean up empty rooms after a short grace period
      setTimeout(() => {
        const r = rooms.get(currentRoomId);
        if (r && r.users.size === 0) rooms.delete(currentRoomId);
      }, 60_000);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Watch Together server running on http://localhost:${PORT}`);
});
