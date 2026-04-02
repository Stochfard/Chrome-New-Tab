const bgLayers = [
  document.querySelector('.bg-a'),
  document.querySelector('.bg-b')
];

const searchForm = document.getElementById('searchForm');
const searchInput = document.getElementById('searchInput');
const clockTime = document.getElementById('clockTime');
const clockSeconds = document.getElementById('clockSeconds');
const clockDate = document.getElementById('clockDate');
const notesInput = document.getElementById('notesInput');

const DB_NAME = 'newtab-bg-cache';
const DB_VERSION = 1;
const STORE_NAME = 'images';

const SLOT_CURRENT = 'current';
const SLOT_NEXT = 'next';
const NOTES_STORAGE_KEY = 'newtabNotes';

const CONFIG = {
  apiKey: '',
  queries: ['girls'],
  categories: '010',
  purity: '110',
  sorting: 'random',
  ratios: '16x9,21x9,32x9',
  atleast: '1920x820',
  pageMin: 1,
  pageMax: 3
};

let activeBgIndex = 0;
let bgObjectUrls = [null, null];
let initPromise = null;
let notesSaveTimer = null;

const timeFormatter = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit'
});

const secondsFormatter = new Intl.DateTimeFormat('ru-RU', {
  second: '2-digit'
});

const dateFormatter = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'long',
  day: 'numeric',
  month: 'long'
});

const dbPromise = openDb();

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function normalizeQueries(queries) {
  if (!Array.isArray(queries)) {
    return [];
  }

  return queries
    .map((query) => String(query).trim())
    .filter(Boolean);
}

function buildWallhavenUrl() {
  const url = new URL('https://wallhaven.cc/api/v1/search');
  const normalizedQueries = normalizeQueries(CONFIG.queries);
  const selectedQuery = normalizedQueries.length ? pickRandom(normalizedQueries) : '';

  if (CONFIG.apiKey) {
    url.searchParams.set('apikey', CONFIG.apiKey);
  }

  if (selectedQuery) {
    url.searchParams.set('q', selectedQuery);
  }

  url.searchParams.set('categories', CONFIG.categories);
  url.searchParams.set('purity', CONFIG.purity);
  url.searchParams.set('sorting', CONFIG.sorting);
  url.searchParams.set('ratios', CONFIG.ratios);
  url.searchParams.set('atleast', CONFIG.atleast);
  url.searchParams.set('page', String(randomInt(CONFIG.pageMin, CONFIG.pageMax)));

  return url.toString();
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'slot' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, executor) {
  const db = await dbPromise;

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);

    let result;

    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));

    Promise.resolve(executor(store))
      .then((value) => {
        result = value;
      })
      .catch((error) => {
        tx.abort();
        reject(error);
      });
  });
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getRecord(slot) {
  return await withStore('readonly', async (store) => {
    const result = await requestToPromise(store.get(slot));
    return result || null;
  });
}

async function putRecord(record) {
  await withStore('readwrite', async (store) => {
    await requestToPromise(store.put(record));
  });
}

async function deleteRecord(slot) {
  await withStore('readwrite', async (store) => {
    await requestToPromise(store.delete(slot));
  });
}

async function promoteNextToCurrent() {
  return await withStore('readwrite', async (store) => {
    const nextRecord = await requestToPromise(store.get(SLOT_NEXT));
    if (!nextRecord) {
      return null;
    }

    const currentRecord = {
      ...nextRecord,
      slot: SLOT_CURRENT,
      savedAt: Date.now()
    };

    await requestToPromise(store.put(currentRecord));
    await requestToPromise(store.delete(SLOT_NEXT));

    return currentRecord;
  });
}

function revokeBgObjectUrl(index) {
  if (bgObjectUrls[index]) {
    URL.revokeObjectURL(bgObjectUrls[index]);
    bgObjectUrls[index] = null;
  }
}

function revokeAllObjectUrls() {
  revokeBgObjectUrl(0);
  revokeBgObjectUrl(1);
}

function setBackgroundFromBlob(blob) {
  if (!blob || !bgLayers[0] || !bgLayers[1]) {
    return;
  }

  const nextIndex = 1 - activeBgIndex;
  const nextLayer = bgLayers[nextIndex];
  const currentLayer = bgLayers[activeBgIndex];

  revokeBgObjectUrl(nextIndex);

  const nextUrl = URL.createObjectURL(blob);
  bgObjectUrls[nextIndex] = nextUrl;
  nextLayer.style.backgroundImage = `url("${nextUrl}")`;

  requestAnimationFrame(() => {
    nextLayer.classList.add('is-visible');
    currentLayer.classList.remove('is-visible');
    activeBgIndex = nextIndex;
  });
}

async function fetchRandomWallpaperMeta() {
  const response = await fetch(buildWallhavenUrl(), { cache: 'no-store' });

  if (!response.ok) {
    throw new Error(`Wallhaven search HTTP ${response.status}`);
  }

  const payload = await response.json();
  const items = Array.isArray(payload?.data) ? payload.data : [];

  if (!items.length) {
    throw new Error('Wallhaven не вернул картинки');
  }

  const item = items[randomInt(0, items.length - 1)];
  if (!item?.path) {
    throw new Error('В ответе Wallhaven нет path');
  }

  return {
    imageUrl: item.path,
    pageUrl: item.url || '',
    id: item.id || ''
  };
}

async function fetchImageBlob(imageUrl) {
  const response = await fetch(imageUrl, { cache: 'no-store' });

  if (!response.ok) {
    throw new Error(`Image download HTTP ${response.status}`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.startsWith('image/')) {
    throw new Error(`Ожидалось изображение, получен content-type: ${contentType || 'unknown'}`);
  }

  return await response.blob();
}

async function saveSlot(slot, blob, meta = {}) {
  await putRecord({
    slot,
    blob,
    imageUrl: meta.imageUrl || '',
    pageUrl: meta.pageUrl || '',
    wallhavenId: meta.id || '',
    savedAt: Date.now()
  });
}

async function prepareNextBackground() {
  try {
    const meta = await fetchRandomWallpaperMeta();
    const blob = await fetchImageBlob(meta.imageUrl);
    await saveSlot(SLOT_NEXT, blob, meta);
  } catch (error) {
    console.error('Не удалось подготовить next фон:', error);
  }
}

async function ensureVisibleBackground() {
  const promotedRecord = await promoteNextToCurrent();
  if (promotedRecord?.blob) {
    await showBackground(promotedRecord.blob);
    void prepareNextBackground();
    return;
  }

  const currentRecord = await getRecord(SLOT_CURRENT);
  if (currentRecord?.blob) {
    await showBackground(currentRecord.blob);
    void prepareNextBackground();
    return;
  }

  const meta = await fetchRandomWallpaperMeta();
  const blob = await fetchImageBlob(meta.imageUrl);

  await saveSlot(SLOT_CURRENT, blob, meta);
  await showBackground(blob);
  void prepareNextBackground();
}

searchForm?.addEventListener('submit', (event) => {
  event.preventDefault();

  const query = searchInput?.value.trim() || '';
  if (!query) {
    return;
  }

  const url = new URL('https://www.google.com/search');
  url.searchParams.set('q', query);
  window.location.assign(url.toString());
});

function updateClock() {
  const now = new Date();

  if (clockTime) {
    clockTime.textContent = timeFormatter.format(now);
  }

  if (clockSeconds) {
    clockSeconds.textContent = secondsFormatter.format(now);
  }

  if (clockDate) {
    clockDate.textContent = dateFormatter.format(now);
  }
}

async function applyClockThemeFromBlob(blob) {
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    if (!ctx) {
      document.body.classList.remove('clock-dark');
      return;
    }

    const size = 64;
    canvas.width = size;
    canvas.height = size;
    ctx.drawImage(bitmap, 0, 0, size, size);

    if (typeof bitmap.close === 'function') {
      bitmap.close();
    }

    const { data } = ctx.getImageData(0, 0, size, size);
    let luminanceSum = 0;
    let count = 0;

    for (let y = 40; y < size; y += 1) {
      for (let x = 40; x < size; x += 1) {
        const index = (y * size + x) * 4;
        const r = data[index];
        const g = data[index + 1];
        const b = data[index + 2];
        const a = data[index + 3] / 255;

        if (a === 0) {
          continue;
        }

        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        luminanceSum += luminance;
        count += 1;
      }
    }

    const averageLuminance = count ? luminanceSum / count : 0;
    document.body.classList.toggle('clock-dark', averageLuminance > 220);
  } catch (error) {
    console.error('Не удалось определить яркость фона:', error);
    document.body.classList.remove('clock-dark');
  }
}

async function showBackground(blob) {
  setBackgroundFromBlob(blob);
  await applyClockThemeFromBlob(blob);
}

async function loadNotes() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const data = await chrome.storage.local.get(NOTES_STORAGE_KEY);
      return typeof data?.[NOTES_STORAGE_KEY] === 'string' ? data[NOTES_STORAGE_KEY] : '';
    }
  } catch (error) {
    console.error('Не удалось загрузить заметки из chrome.storage:', error);
  }

  try {
    return localStorage.getItem(NOTES_STORAGE_KEY) || '';
  } catch (error) {
    console.error('Не удалось загрузить заметки из localStorage:', error);
    return '';
  }
}

async function saveNotes(value) {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [NOTES_STORAGE_KEY]: value });
      return;
    }
  } catch (error) {
    console.error('Не удалось сохранить заметки в chrome.storage:', error);
  }

  try {
    localStorage.setItem(NOTES_STORAGE_KEY, value);
  } catch (error) {
    console.error('Не удалось сохранить заметки в localStorage:', error);
  }
}

function bindNotes() {
  if (!notesInput) {
    return;
  }

  void loadNotes().then((value) => {
    notesInput.value = value;
  });

  notesInput.addEventListener('input', () => {
    window.clearTimeout(notesSaveTimer);
    notesSaveTimer = window.setTimeout(() => {
      void saveNotes(notesInput.value);
    }, 250);
  });
}

async function init() {
  if (!initPromise) {
    initPromise = (async () => {
      updateClock();
      bindNotes();
      await ensureVisibleBackground();
    })().catch((error) => {
      console.error('Ошибка инициализации страницы:', error);
    });
  }

  await initPromise;
}

updateClock();
setInterval(updateClock, 1000);
window.addEventListener('beforeunload', revokeAllObjectUrls);

void init();
