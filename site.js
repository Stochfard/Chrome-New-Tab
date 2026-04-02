const bgLayers = [
  document.querySelector('.bg-a'),
  document.querySelector('.bg-b')
];

let activeBgIndex = 0;
const bgObjectUrls = [null, null];

const DB_NAME = 'newtab-bg-cache';
const DB_VERSION = 1;
const STORE_NAME = 'images';

const SLOT_CURRENT = 'current';
const SLOT_NEXT = 'next';

const CONFIG = {
  apiKey: 'W5uLhFWwczmIM8gNg5lNrrzWbPuClaxP',
  queries: [
    'girls'
  ],
  categories: '010',
  purity: '110',
  sorting: 'random',
  ratios: '16x9,21x9,32x9',
  atleast: '1920x820',
  pageMin: 1,
  pageMax: 3
};

let currentObjectUrl = null;
let initPromise = null;

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function buildWallhavenUrl() {
  const url = new URL('https://wallhaven.cc/api/v1/search');

  if (CONFIG.apiKey) {
    url.searchParams.set('apikey', CONFIG.apiKey);
  }

  if (CONFIG.query) {
    url.searchParams.set('q', CONFIG.query);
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

async function getRecord(slot) {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(slot);

    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function putRecord(record) {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.put(record);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function deleteRecord(slot) {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.delete(slot);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function moveRecord(fromSlot, toSlot) {
  const record = await getRecord(fromSlot);
  if (!record) return null;

  await putRecord({
    ...record,
    slot: toSlot,
    savedAt: Date.now()
  });

  await deleteRecord(fromSlot);
  return await getRecord(toSlot);
}

function setBackgroundFromBlob(blob) {
  if (!blob || !bgLayers[0] || !bgLayers[1]) {
    return;
  }

  const nextIndex = 1 - activeBgIndex;
  const nextLayer = bgLayers[nextIndex];
  const currentLayer = bgLayers[activeBgIndex];

  if (bgObjectUrls[nextIndex]) {
    URL.revokeObjectURL(bgObjectUrls[nextIndex]);
    bgObjectUrls[nextIndex] = null;
  }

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
  const items = payload?.data ?? [];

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
  const nextRecord = await getRecord(SLOT_NEXT);
  if (nextRecord?.blob) {
    await deleteRecord(SLOT_CURRENT);
    await moveRecord(SLOT_NEXT, SLOT_CURRENT);

    const currentRecord = await getRecord(SLOT_CURRENT);
    if (currentRecord?.blob) {
      await showBackground(currentRecord.blob);
      prepareNextBackground();
      return;
    }
  }

  const currentRecord = await getRecord(SLOT_CURRENT);
  if (currentRecord?.blob) {
    await showBackground(currentRecord.blob);
    prepareNextBackground();
    return;
  }

  const meta = await fetchRandomWallpaperMeta();
  const blob = await fetchImageBlob(meta.imageUrl);

  await saveSlot(SLOT_CURRENT, blob, meta);
  await showBackground(blob);

  prepareNextBackground();
}

const searchForm = document.getElementById('searchForm');
const searchInput = document.getElementById('searchInput');
const clockTime = document.getElementById('clockTime');
const clockSeconds = document.getElementById('clockSeconds');
const clockDate = document.getElementById('clockDate');
const notesInput = document.getElementById('notesInput');

searchForm?.addEventListener('submit', (event) => {
  event.preventDefault();

  const query = searchInput.value.trim();
  if (!query) {
    return;
  }

  const url = new URL('https://www.google.com/search');
  url.searchParams.set('q', query);

  window.location.href = url.toString();
});


function updateClock() {
  const now = new Date();

  const timeText = now.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit'
  });

  const secondsText = now.toLocaleTimeString('ru-RU', {
    second: '2-digit'
  });

  const dateText = now.toLocaleDateString('ru-RU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long'
  });

  if (clockTime) {
    clockTime.textContent = timeText;
  }

  if (clockSeconds) {
    clockSeconds.textContent = secondsText;
  }

  if (clockDate) {
    clockDate.textContent = dateText;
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

    for (let y = 40; y < size; y++) {
      for (let x = 40; x < size; x++) {
        const i = (y * size + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const a = data[i + 3] / 255;

        if (a === 0) continue;

        const luminance =
          0.2126 * r +
          0.7152 * g +
          0.0722 * b;

        luminanceSum += luminance;
        count++;
      }
    }

    const avg = count ? luminanceSum / count : 0;

    if (avg > 150) {
      document.body.classList.add('clock-dark');
    } else {
      document.body.classList.remove('clock-dark');
    }
  } catch (error) {
    console.error('Не удалось определить яркость фона:', error);
    document.body.classList.remove('clock-dark');
  }
}

async function showBackground(blob) {
  setBackgroundFromBlob(blob);
  await applyClockThemeFromBlob(blob);
}

updateClock();
setInterval(updateClock, 1000);

async function init() {
  if (!initPromise) {
    initPromise = ensureVisibleBackground().catch((error) => {
      console.error('Ошибка инициализации фона:', error);
    });
  }

  await initPromise;
}

init();
