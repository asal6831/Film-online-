// ---------------------------------------------------------------------------
// Query params & basic state
// ---------------------------------------------------------------------------
const params = new URLSearchParams(window.location.search);
const roomId = (params.get('room') || '').toUpperCase();
const myName = params.get('name') || 'مهمان';
const isHost = params.get('host') === '1';
const initialSrc = params.get('src') || '';

let selectedMovie = null;
try {
  selectedMovie = JSON.parse(sessionStorage.getItem('wt_movie') || 'null');
} catch (_) { selectedMovie = null; }

if (!roomId || !/^[A-Z0-9]{6}$/.test(roomId)) {
  alert('کد اتاق نامعتبر است.');
  window.location.href = 'index.html';
}

function el(id) { return document.getElementById(id); }
function escapeForAttr(s) { const d = document.createElement('div'); d.textContent = s ?? ''; return d.innerHTML; }

// ---------------------------------------------------------------------------
// UI: room code & invite link
// ---------------------------------------------------------------------------
el('roomCodeLabel').textContent = `کد اتاق: ${roomId}`;
const inviteUrl = `${window.location.origin}/room.html?room=${roomId}`;
el('inviteLink').value = inviteUrl;

function toast(msg) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2200);
}

el('copyLinkBtn').addEventListener('click', () => copyInvite());
function copyInvite() {
  navigator.clipboard?.writeText(inviteUrl).then(() => toast('لینک دعوت کپی شد ✅'))
    .catch(() => toast('کپی نشد، لینک رو دستی کپی کن.'));
}

el('leaveBtn').addEventListener('click', () => {
  window.location.href = 'index.html';
});

// ---------------------------------------------------------------------------
// Movie info display
// ---------------------------------------------------------------------------
function renderMovie(movie) {
  if (!movie) return;
  el('movieTitle').textContent = movie.title || 'فیلم بدون‌نام';
  el('movieYear').textContent = movie.year || '';
  if (movie.poster) {
    const p = el('moviePoster');
    p.src = movie.poster;
    p.style.display = 'block';
  }
}
if (selectedMovie) renderMovie(selectedMovie);

// ---------------------------------------------------------------------------
// Peer list
// ---------------------------------------------------------------------------
const peers = new Map(); // id -> { name, online }

function initials(name) {
  return (name || '?').trim().slice(0, 2);
}

function renderPeers(myId) {
  const list = el('peerList');
  const rows = [];
  rows.push(`
    <div class="peer">
      <div class="avatar">${escapeForAttr(initials(myName))}</div>
      <div>${escapeForAttr(myName)} (تو)</div>
      <span class="status-dot"></span>
    </div>
  `);
  peers.forEach((p) => {
    rows.push(`
      <div class="peer">
        <div class="avatar">${escapeForAttr(initials(p.name))}</div>
        <div>${escapeForAttr(p.name)}</div>
        <span class="status-dot ${p.online ? '' : 'offline'}"></span>
      </div>
    `);
  });
  if (peers.size === 0) {
    rows.push(`<div style="color:var(--text-3); font-size:13px;">در انتظار ورود پارتنر... لینک دعوت رو براش بفرست.</div>`);
  }
  list.innerHTML = rows.join('');
}
renderPeers();

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------
function addChatMessage(msg, mine) {
  const box = el('chatMessages');
  const time = new Date(msg.time).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  const div = document.createElement('div');
  div.className = `chat-msg ${mine ? 'me' : 'other'}`;
  div.innerHTML = `
    <div class="meta">${escapeForAttr(msg.name)} · ${time}</div>
    <div class="bubble"></div>
  `;
  div.querySelector('.bubble').textContent = stripTags(msg.text);
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}
function stripTags(html) {
  const d = document.createElement('div');
  d.innerHTML = html;
  return d.textContent || '';
}

el('chatSendBtn').addEventListener('click', sendChat);
el('chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
function sendChat() {
  const input = el('chatInput');
  const text = input.value.trim();
  if (!text) return;
  socket.emit('chat:message', text);
  input.value = '';
}

// ---------------------------------------------------------------------------
// Unified player abstraction (HTML5 <video> or YouTube IFrame API)
// ---------------------------------------------------------------------------
const player = {
  kind: null, // 'video' | 'youtube'
  ytPlayer: null,
  videoEl: el('videoPlayer'),
  ready: false,
  suppressEvents: false, // true while we're applying a remote change

  load(source) {
    el('noMediaMsg').style.display = 'none';
    if (source.type === 'youtube') {
      this.kind = 'youtube';
      this.videoEl.style.display = 'none';
      el('ytPlayer').style.display = 'block';
      el('customControls').style.display = 'flex';
      loadYouTube(source.url);
    } else {
      this.kind = 'video';
      el('ytPlayer').style.display = 'none';
      this.videoEl.style.display = 'block';
      el('customControls').style.display = 'none'; // native controls used
      this.videoEl.src = source.url;
      this.ready = true;
      attachNativeVideoEvents();
    }
  },

  play() { this.kind === 'youtube' ? this.ytPlayer?.playVideo() : this.videoEl.play(); },
  pause() { this.kind === 'youtube' ? this.ytPlayer?.pauseVideo() : this.videoEl.pause(); },
  seekTo(t) { this.kind === 'youtube' ? this.ytPlayer?.seekTo(t, true) : (this.videoEl.currentTime = t); },
  getCurrentTime() {
    return this.kind === 'youtube' ? (this.ytPlayer?.getCurrentTime() || 0) : this.videoEl.currentTime;
  },
};

el('setSourceBtn').addEventListener('click', () => openModal('sourceModal'));
document.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', () => closeModal(btn.dataset.close)));
function openModal(id) { el(id).classList.remove('hidden'); }
function closeModal(id) { el(id).classList.add('hidden'); }

el('confirmSource').addEventListener('click', () => {
  const url = el('sourceInput').value.trim();
  if (!/^https?:\/\//i.test(url)) { toast('یک لینک معتبر وارد کن.'); return; }
  const type = /youtube\.com|youtu\.be/i.test(url) ? 'youtube' : 'video';
  socket.emit('source:set', { url, type });
  closeModal('sourceModal');
});

if (initialSrc) {
  // host pre-filled a source via the create-room modal; will be sent after join
}

// ---- YouTube IFrame API -----------------------------------------------
let ytApiReady = false;
let pendingYtUrl = null;
window.onYouTubeIframeAPIReady = function () {
  ytApiReady = true;
  if (pendingYtUrl) { createYtPlayer(pendingYtUrl); pendingYtUrl = null; }
};

function extractYoutubeId(url) {
  const m = url.match(/(?:youtu\.be\/|youtube\.com.*(?:\?|&)v=|youtube\.com\/embed\/)([\w-]{11})/);
  return m ? m[1] : null;
}

function loadYouTube(url) {
  const id = extractYoutubeId(url);
  if (!id) { toast('لینک یوتیوب معتبر نیست.'); return; }
  if (!ytApiReady) { pendingYtUrl = url; return; }
  createYtPlayer(url);
}

function createYtPlayer(url) {
  const id = extractYoutubeId(url);
  if (player.ytPlayer) {
    player.ytPlayer.loadVideoById(id);
    return;
  }
  player.ytPlayer = new YT.Player('ytPlayer', {
    videoId: id,
    playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
    events: {
      onReady: () => { player.ready = true; startCustomControlsLoop(); },
      onStateChange: onYtStateChange,
    },
  });
}

let lastYtState = null;
function onYtStateChange(e) {
  if (player.suppressEvents) return;
  if (e.data === YT.PlayerState.PLAYING) {
    socket.emit('playback:play', { time: player.getCurrentTime() });
  } else if (e.data === YT.PlayerState.PAUSED) {
    socket.emit('playback:pause', { time: player.getCurrentTime() });
  }
}

function startCustomControlsLoop() {
  setInterval(() => {
    if (player.kind !== 'youtube' || !player.ready) return;
    const dur = player.ytPlayer.getDuration?.() || 0;
    const cur = player.getCurrentTime();
    el('seekBar').max = dur || 100;
    if (!seeking) el('seekBar').value = cur;
    el('timeLabel').textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;
    const state = player.ytPlayer.getPlayerState?.();
    el('playPauseBtn').textContent = state === YT.PlayerState.PLAYING ? '⏸️' : '▶️';
  }, 500);
}

let seeking = false;
el('seekBar').addEventListener('input', () => { seeking = true; });
el('seekBar').addEventListener('change', () => {
  const t = Number(el('seekBar').value);
  player.suppressEvents = true;
  player.seekTo(t);
  socket.emit('playback:seek', { time: t });
  seeking = false;
  setTimeout(() => (player.suppressEvents = false), 300);
});
el('playPauseBtn').addEventListener('click', () => {
  const state = player.ytPlayer?.getPlayerState?.();
  if (state === YT.PlayerState.PLAYING) {
    player.pause();
    socket.emit('playback:pause', { time: player.getCurrentTime() });
  } else {
    player.play();
    socket.emit('playback:play', { time: player.getCurrentTime() });
  }
});

function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

// ---- HTML5 <video> events -----------------------------------------------
function attachNativeVideoEvents() {
  const v = player.videoEl;
  v.addEventListener('play', () => {
    if (player.suppressEvents) return;
    socket.emit('playback:play', { time: v.currentTime });
  });
  v.addEventListener('pause', () => {
    if (player.suppressEvents) return;
    socket.emit('playback:pause', { time: v.currentTime });
  });
  let lastSeekEmit = 0;
  v.addEventListener('seeked', () => {
    if (player.suppressEvents) return;
    const now = Date.now();
    if (now - lastSeekEmit < 200) return;
    lastSeekEmit = now;
    socket.emit('playback:seek', { time: v.currentTime });
  });
  v.addEventListener('waiting', () => socket.emit('playback:buffer', { time: v.currentTime, state: 'buffering' }));
  v.addEventListener('canplay', () => socket.emit('playback:buffer', { time: v.currentTime, state: 'ready' }));
}

// ---------------------------------------------------------------------------
// Socket.IO connection & room join
// ---------------------------------------------------------------------------
const socket = io(window.location.origin, { transports: ['websocket', 'polling'] });

socket.on('connect', () => {
  socket.emit('room:join', { roomId, name: myName, movie: selectedMovie }, (res) => {
    if (!res || !res.ok) {
      alert(res?.error || 'ورود به اتاق ناموفق بود.');
      window.location.href = 'index.html';
      return;
    }
    if (res.movie) { selectedMovie = res.movie; renderMovie(res.movie); }
    res.peers.forEach((p) => peers.set(p.id, { name: p.name, online: true }));
    renderPeers();

    if (res.source) {
      player.load(res.source);
      applyRemotePlayback(res.playback);
    } else if (isHost && initialSrc) {
      const type = /youtube\.com|youtu\.be/i.test(initialSrc) ? 'youtube' : 'video';
      socket.emit('source:set', { url: initialSrc, type });
    }
  });
});

socket.on('peer:joined', (p) => {
  peers.set(p.id, { name: p.name, online: true });
  renderPeers();
  toast(`${p.name} وارد اتاق شد 🎉`);
});

socket.on('peer:left', (p) => {
  const existing = peers.get(p.id);
  if (existing) existing.online = false;
  renderPeers();
  toast('پارتنرت از اتاق خارج شد.');
});

socket.on('movie:changed', (movie) => { selectedMovie = movie; renderMovie(movie); });

socket.on('source:changed', (source) => { player.load(source); });

socket.on('chat:message', (msg) => addChatMessage(msg, msg.from === socket.id));

// ---------------------------------------------------------------------------
// Apply remote playback events (from partner)
// ---------------------------------------------------------------------------
function applyRemotePlayback(pb) {
  if (!pb || !player.ready && player.kind !== 'youtube') {
    // will sync once ready via loadedmetadata
  }
  player.suppressEvents = true;
  if (typeof pb?.time === 'number') player.seekTo(pb.time);
  if (pb?.status === 'playing') player.play(); else player.pause();
  setTimeout(() => (player.suppressEvents = false), 300);
}

socket.on('playback:sync', (payload) => {
  player.suppressEvents = true;
  if (typeof payload.time === 'number') {
    // small threshold to avoid jitter loops
    const cur = player.getCurrentTime();
    if (Math.abs(cur - payload.time) > 0.75) player.seekTo(payload.time);
  }
  if (payload.event === 'play') player.play();
  if (payload.event === 'pause') player.pause();
  setTimeout(() => (player.suppressEvents = false), 300);
});
