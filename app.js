// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const API_BASE = window.location.origin; // backend serves the frontend too
const RECENT_KEY = 'watchtogether_recent_movies';

// ---------------------------------------------------------------------------
// Splash screen (shown once per browser)
// ---------------------------------------------------------------------------
window.addEventListener('load', () => {
  const splash = document.getElementById('splash');
  setTimeout(() => splash.classList.add('hidden'), 1600);
});

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let selectedMovie = null; // { id, title, year, overview, poster }

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function el(id) { return document.getElementById(id); }

function movieCardHTML(movie) {
  const poster = movie.poster || 'https://via.placeholder.com/300x450/1a1a26/6b6b7d?text=No+Poster';
  return `
    <div class="movie-card" data-id="${movie.id}">
      <img class="movie-poster" src="${poster}" alt="${escapeHtml(movie.title)}" loading="lazy" />
      <div class="movie-info">
        <div class="movie-title">${escapeHtml(movie.title)}</div>
        <div class="movie-year">${movie.year || ''}</div>
      </div>
    </div>
  `;
}

function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str ?? '';
  return d.innerHTML;
}

function renderGrid(containerId, movies, emptyMsg) {
  const c = el(containerId);
  if (!movies || movies.length === 0) {
    c.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
    return;
  }
  c.innerHTML = movies.map(movieCardHTML).join('');
  c.querySelectorAll('.movie-card').forEach((card) => {
    card.addEventListener('click', () => {
      const id = Number(card.dataset.id);
      const movie = movies.find((m) => m.id === id);
      onMovieSelected(movie);
    });
  });
}

function onMovieSelected(movie) {
  selectedMovie = movie;
  saveRecent(movie);
  renderRecent();
  openModal('createModal');
}

function saveRecent(movie) {
  let list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
  list = list.filter((m) => m.id !== movie.id);
  list.unshift(movie);
  list = list.slice(0, 10);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

function renderRecent() {
  const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
  renderGrid('recentGrid', list, 'هنوز فیلمی انتخاب نکردی.');
}

// ---------------------------------------------------------------------------
// Search & popular
// ---------------------------------------------------------------------------
async function doSearch() {
  const q = el('searchInput').value.trim();
  if (!q) return;
  el('searchResultsSection').style.display = 'block';
  el('searchResults').innerHTML = '<div class="empty-state">در حال جستجو...</div>';
  try {
    const res = await fetch(`${API_BASE}/api/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    renderGrid('searchResults', data.results, 'نتیجه‌ای پیدا نشد.');
  } catch (err) {
    el('searchResults').innerHTML = '<div class="empty-state">خطا در جستجو. سرور بک‌اند در دسترس است؟</div>';
  }
}

async function loadPopular() {
  try {
    const res = await fetch(`${API_BASE}/api/popular`);
    const data = await res.json();
    renderGrid('popularGrid', data.results, 'فیلمی برای نمایش نیست (کلید TMDB تنظیم نشده؟).');
  } catch (err) {
    el('popularGrid').innerHTML = '<div class="empty-state">اتصال به سرور برقرار نشد.</div>';
  }
}

el('searchBtn').addEventListener('click', doSearch);
el('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------
function openModal(id) { el(id).classList.remove('hidden'); }
function closeModal(id) { el(id).classList.add('hidden'); }

document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.close));
});

el('createRoomBtn').addEventListener('click', () => openModal('createModal'));
el('createRoomBtnHeader').addEventListener('click', () => openModal('createModal'));
el('joinRoomBtn').addEventListener('click', () => openModal('joinModal'));
el('joinRoomBtnHeader').addEventListener('click', () => openModal('joinModal'));

// ---------------------------------------------------------------------------
// Create room
// ---------------------------------------------------------------------------
el('confirmCreateRoom').addEventListener('click', async () => {
  const name = el('createName').value.trim();
  const videoUrl = el('videoUrlInput').value.trim();
  const errorBox = el('createError');
  errorBox.style.display = 'none';

  if (!name) {
    errorBox.textContent = 'لطفاً اسمت رو وارد کن.';
    errorBox.style.display = 'block';
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ movie: selectedMovie }),
    });
    const data = await res.json();
    if (!data.roomId) throw new Error('no room id');

    const params = new URLSearchParams({
      room: data.roomId,
      name,
      host: '1',
    });
    if (selectedMovie) params.set('movieId', selectedMovie.id);
    if (videoUrl) params.set('src', videoUrl);
    sessionStorage.setItem('wt_movie', JSON.stringify(selectedMovie || null));

    window.location.href = `room.html?${params.toString()}`;
  } catch (err) {
    errorBox.textContent = 'ساخت اتاق با خطا مواجه شد. سرور بک‌اند روشن است؟';
    errorBox.style.display = 'block';
  }
});

// ---------------------------------------------------------------------------
// Join room
// ---------------------------------------------------------------------------
el('confirmJoinRoom').addEventListener('click', () => {
  const name = el('joinName').value.trim();
  const code = el('joinCode').value.trim().toUpperCase();
  const errorBox = el('joinError');
  errorBox.style.display = 'none';

  if (!name || !/^[A-Z0-9]{6}$/.test(code)) {
    errorBox.textContent = 'اسم و یک کد اتاق ۶ کاراکتری معتبر وارد کن.';
    errorBox.style.display = 'block';
    return;
  }

  const params = new URLSearchParams({ room: code, name });
  window.location.href = `room.html?${params.toString()}`;
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
loadPopular();
renderRecent();
