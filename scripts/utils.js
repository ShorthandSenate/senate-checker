const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DATA_DIR = path.join(ROOT_DIR, 'public', 'data');
const CONFIG_DIR = path.join(ROOT_DIR, 'config');
const CACHE_DIR = path.join(ROOT_DIR, 'data');

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function getIctTimestamp(date = new Date()) {
  const ict = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const yyyy = ict.getUTCFullYear();
  const mm = String(ict.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ict.getUTCDate()).padStart(2, '0');
  const hh = String(ict.getUTCHours()).padStart(2, '0');
  const min = String(ict.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} ICT`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripHtml(html = '') {
  return decodeHtmlEntities(String(html).replace(/<[^>]+>/g, ' '))
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Safety-Guarded File Writer
 * Never overwrites an existing valid file if fetched count < minCount.
 */
function safeWriteTextFile(filePath, content, { count, minCount = 1, sourceName = 'source' }) {
  ensureDir(path.dirname(filePath));
  const exists = fs.existsSync(filePath);
  if (count < minCount || !content || !content.trim()) {
    const msg = `[SAFETY GUARD] ${sourceName}: fetched ${count} records (< min ${minCount}). Keeping previous file${exists ? '' : ' (none existed)'}.`;
    console.warn(msg);
    return { written: false, keptPrevious: exists, warning: msg };
  }

  // Only rewrite if actual data body changed (ignore timestamp line if data is identical)
  const normalizeForDiff = (txt) =>
    txt
      .split(/\r?\n/)
      .filter((line) => !line.startsWith('อัปเดตล่าสุด:') && !line.startsWith('Last Updated:'))
      .join('\n')
      .trim();

  if (exists) {
    const prev = fs.readFileSync(filePath, 'utf8');
    if (normalizeForDiff(prev) === normalizeForDiff(content)) {
      console.log(`[NO CHANGE] ${sourceName}: ${count} records unchanged — preserving existing file.`);
      return { written: false, unchanged: true, count };
    }
  }

  fs.writeFileSync(filePath, content, 'utf8');
  console.log(`[SAVED] ${sourceName}: wrote ${count} records -> ${path.relative(ROOT_DIR, filePath)}`);
  return { written: true, count };
}

function updateManifest(sourceKey, info) {
  ensureDir(PUBLIC_DATA_DIR);
  const manifestPath = path.join(PUBLIC_DATA_DIR, 'manifest.json');
  let manifest = {
    last_checked_ict: getIctTimestamp(),
    sources: {},
  };
  if (fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (_) {}
  }
  manifest.last_checked_ict = getIctTimestamp();
  manifest.sources = manifest.sources || {};
  manifest.sources[sourceKey] = {
    ...(manifest.sources[sourceKey] || {}),
    ...info,
    checked_at_ict: getIctTimestamp(),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

function loadPlaywright() {
  try {
    return require('playwright');
  } catch (_) {
    // Fallback for Windows local dev when node_modules is kept off Google Drive
    const localCache = path.join(process.env.LOCALAPPDATA || '', 'senate-hub-node', 'node_modules', 'playwright');
    if (fs.existsSync(localCache)) {
      return require(localCache);
    }
    throw new Error('Playwright not found. Run "npm install" and "npx playwright install chromium".');
  }
}

module.exports = {
  ROOT_DIR,
  PUBLIC_DATA_DIR,
  CONFIG_DIR,
  CACHE_DIR,
  ensureDir,
  getIctTimestamp,
  sleep,
  decodeHtmlEntities,
  stripHtml,
  safeWriteTextFile,
  updateManifest,
  loadPlaywright,
};
