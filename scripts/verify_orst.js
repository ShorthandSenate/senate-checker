const fs = require('fs');
const path = require('path');
const https = require('https');
const {
  PUBLIC_DATA_DIR,
  CONFIG_DIR,
  CACHE_DIR,
  getIctTimestamp,
  sleep,
  stripHtml,
  safeWriteTextFile,
  updateManifest,
} = require('./utils');

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const SEED_PATH = path.join(CACHE_DIR, 'orst_seed_words.json');
const WATCH_PATH = path.join(CONFIG_DIR, 'watch_words.txt');
const VERIFIED_CACHE_PATH = path.join(CACHE_DIR, 'orst_verified_cache.json');

function httpsGetJsonInsecure(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        // transliteration.orst.go.th:9090 occasionally serves an expired TLS cert
        rejectUnauthorized: false,
        headers: { 'User-Agent': USER_AGENT },
        timeout: 15000,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(data) });
          } catch (e) {
            resolve({ status: res.statusCode, data: [], raw: data });
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);
  });
}

async function queryDictionary2554(word) {
  if (!word) return { found: false, entries: [] };
  const res = await fetch('https://dictionary.orst.go.th/func_lookup.php', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
    },
    body: new URLSearchParams({
      word: word.trim(),
      funcName: 'lookupWord',
      status: 'lookup',
    }).toString(),
    signal: AbortSignal.timeout(15000),
  });
  const html = await res.text();
  if (html.includes('ไม่พบคำศัพท์')) {
    return { found: false, entries: [] };
  }
  const entries = [];
  const panelRegex = /<div\s+class="panel-heading"[^>]*>[\s\S]*?<b>([\s\S]*?)<\/b>[\s\S]*?<div\s+class="panel-body"[^>]*>([\s\S]*?)<\/div>/gi;
  let m;
  while ((m = panelRegex.exec(html)) !== null) {
    const headword = stripHtml(m[1]);
    const definition = stripHtml(m[2]);
    if (headword) entries.push({ headword, definition });
  }
  return { found: entries.length > 0, entries };
}

async function queryCoinedWord(word) {
  if (!word) return { found: false, entries: [] };
  const res = await fetch('https://coined-word.orst.go.th/func_lookup.php', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': USER_AGENT,
    },
    body: new URLSearchParams({
      word: word.trim(),
      funcName: 'lookupWord',
      book_id: '0',
      status: 'lookup',
      loc: '',
    }).toString(),
    signal: AbortSignal.timeout(15000),
  });
  const html = await res.text();
  if (html.includes('ไม่พบคำศัพท์')) {
    return { found: false, entries: [] };
  }
  const entries = [];
  const panelRegex = /<div\s+class="panel-heading"[^>]*>[\s\S]*?<b>([\s\S]*?)<\/b>[\s\S]*?<div\s+class="panel-body"[^>]*>([\s\S]*?)<\/div>/gi;
  let m;
  while ((m = panelRegex.exec(html)) !== null) {
    const domain = stripHtml(m[1]);
    const bodyText = stripHtml(m[2]);
    if (domain || bodyText) {
      entries.push({ domain, text: bodyText });
    }
  }
  return { found: entries.length > 0, entries };
}

async function queryTransliteration(word) {
  if (!word) return { found: false, entries: [] };
  const url =
    'https://transliteration.orst.go.th:9090/api/v1/searchlist/page/20/1?search=' +
    encodeURIComponent(word.trim()) +
    '&start=&end=&languageId=&categoryId=&mode=';
  try {
    const { status, data } = await httpsGetJsonInsecure(url);
    if (status !== 200 || !Array.isArray(data)) {
      return { found: false, entries: [] };
    }
    const lowerQ = word.trim().toLowerCase();
    const entries = data.map((item) => ({
      alphabet: (item.alphabet || '').trim(),
      transcription: (item.transcription || item.mean || '').trim(),
      language: item.languageName || '',
      category: item.categoryName || '',
    }));
    // Prioritize exact match on English or Thai token
    const exact = entries.filter((e) => {
      const tokens = e.alphabet.split(',').map((t) => t.trim().toLowerCase());
      return (
        tokens.includes(lowerQ) ||
        e.transcription.toLowerCase() === lowerQ
      );
    });
    return {
      found: entries.length > 0,
      exactFound: exact.length > 0,
      entries: exact.length > 0 ? exact : entries.slice(0, 5),
    };
  } catch (err) {
    return { found: false, entries: [], error: err.message };
  }
}

function isThaiText(str = '') {
  return /[\u0E00-\u0E7F]/.test(str);
}

/**
 * Verify a single word against all 3 ORST websites using exact Thai Senate rules:
 * - Rule 1 (NO_PARENTHESIS): Found in dictionary.orst.go.th OR coined-word.orst.go.th WITH an explicit Thai transliteration spelling.
 * - Rule 2 (REQUIRE_PARENTHESIS): Not found in either, OR coined-word.orst.go.th only provides a Thai translation (not a transliteration).
 * - Rule 3: transliteration.orst.go.th is ONLY for official Thai spelling reference, NEVER used to remove parentheses.
 */
async function verifyWordLive(inputRaw) {
  let thai = '';
  let english = '';
  if (typeof inputRaw === 'string') {
    const parts = inputRaw.split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      thai = isThaiText(parts[0]) ? parts[0] : parts[1];
      english = isThaiText(parts[0]) ? parts[1] : parts[0];
    } else if (parts.length === 1) {
      if (isThaiText(parts[0])) thai = parts[0];
      else english = parts[0];
    }
  } else {
    thai = (inputRaw.thai || '').trim();
    english = (inputRaw.english || '').trim();
  }

  // Step 1: Check transliteration.orst.go.th first to learn official Thai spelling if user only provided English
  const translitQuery = english || thai;
  const translitRes = await queryTransliteration(translitQuery);
  const officialThaiSpelling =
    thai ||
    (translitRes.exactFound && translitRes.entries[0] ? translitRes.entries[0].transcription : '') ||
    (translitRes.entries[0] ? translitRes.entries[0].transcription : '');

  // Check if word exists in pre-seeded official Senate list
  const seed = loadSeedWords();
  const seedNoParen = seed.no_parenthesis.find(
    (s) =>
      (thai && s.thai === thai) ||
      (english && s.english.toLowerCase() === english.toLowerCase()) ||
      (officialThaiSpelling && s.thai === officialThaiSpelling)
  );
  const seedReqParen = seed.require_parenthesis.find(
    (s) =>
      (thai && s.thai === thai) ||
      (english && s.english.toLowerCase() === english.toLowerCase()) ||
      (officialThaiSpelling && s.thai === officialThaiSpelling)
  );

  // Step 2: Check dictionary.orst.go.th (using Thai spelling)
  const dictRes = officialThaiSpelling
    ? await queryDictionary2554(officialThaiSpelling)
    : { found: false, entries: [] };

  // Step 3: Check coined-word.orst.go.th (using English term if present, else Thai)
  const coinedQuery = english || officialThaiSpelling;
  const coinedRes = await queryCoinedWord(coinedQuery);

  // Determine if coined-word contains an explicit Thai transliteration matching officialThaiSpelling
  let coinedHasTransliteration = false;
  if (coinedRes.found && officialThaiSpelling) {
    coinedHasTransliteration = coinedRes.entries.some((e) =>
      e.text.includes(officialThaiSpelling)
    );
  }

  // Apply Senate Rules
  let verdict = 'REQUIRE_PARENTHESIS';
  let reason = '';

  if (dictRes.found) {
    verdict = 'NO_PARENTHESIS';
    reason = `พบในพจนานุกรมฯ ๒๕๕๔ (${dictRes.entries[0].headword})`;
  } else if (coinedHasTransliteration) {
    verdict = 'NO_PARENTHESIS';
    reason = `พบคำทับศัพท์ "${officialThaiSpelling}" ในศัพท์บัญญัติ ๔๐ สาขาวิชา (${coinedRes.entries[0].domain})`;
  } else if (seedNoParen) {
    verdict = 'NO_PARENTHESIS';
    reason = `ยืนยันตามบัญชีหลักสำนักฯ (${seedNoParen.source})`;
  } else if (coinedRes.found && !coinedHasTransliteration) {
    verdict = 'REQUIRE_PARENTHESIS';
    reason = `ศัพท์บัญญัติฯ มีเฉพาะคำแปลไทย (${coinedRes.entries.map((e) => e.text).slice(0, 2).join(' / ')}) ไม่มีรูปทับศัพท์`;
  } else if (seedReqParen) {
    verdict = 'REQUIRE_PARENTHESIS';
    reason = seedReqParen.note;
  } else {
    verdict = 'REQUIRE_PARENTHESIS';
    reason = 'ไม่พบในพจนานุกรมฯ ๒๕๕๔ และศัพท์บัญญัติ ๔๐ สาขาวิชา';
  }

  return {
    query: inputRaw,
    thai: officialThaiSpelling || thai || (seedNoParen && seedNoParen.thai) || (seedReqParen && seedReqParen.thai) || '',
    english: english || (seedNoParen && seedNoParen.english) || (seedReqParen && seedReqParen.english) || '',
    verdict,
    verdict_th:
      verdict === 'NO_PARENTHESIS'
        ? 'ใช้ภาษาไทยล้วน ไม่ต้องใส่วงเล็บภาษาอังกฤษ'
        : 'ต้องใส่วงเล็บภาษาอังกฤษครั้งแรกของแต่ละระเบียบวาระ',
    reason,
    sources: {
      dictionary_2554: dictRes,
      coined_word: { ...coinedRes, has_transliteration: coinedHasTransliteration },
      transliteration_ref_only: translitRes,
    },
    checked_at_ict: getIctTimestamp(),
  };
}

function loadSeedWords() {
  if (!fs.existsSync(SEED_PATH)) {
    return { no_parenthesis: [], require_parenthesis: [] };
  }
  return JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
}

function loadWatchWords() {
  if (!fs.existsSync(WATCH_PATH)) return [];
  return fs
    .readFileSync(WATCH_PATH, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

function loadCache() {
  if (!fs.existsSync(VERIFIED_CACHE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(VERIFIED_CACHE_PATH, 'utf8'));
  } catch (_) {
    return {};
  }
}

function saveCache(cache) {
  fs.writeFileSync(VERIFIED_CACHE_PATH, JSON.stringify(cache, null, 2) + '\n', 'utf8');
}

async function syncOrstVerified({ forceRecheckWatch = false } = {}) {
  const seed = loadSeedWords();
  const watchList = loadWatchWords();
  const cache = loadCache();

  for (const rawWord of watchList) {
    if (!forceRecheckWatch && cache[rawWord]) continue;
    console.log(`[orst] Verifying watch word: "${rawWord}" ...`);
    const res = await verifyWordLive(rawWord);
    cache[rawWord] = res;
    saveCache(cache);
    await sleep(1200); // Polite rate-limit
  }

  // Merge seed + watch words without duplicates
  const noParenMap = new Map();
  const reqParenMap = new Map();

  for (const item of seed.no_parenthesis) {
    noParenMap.set(item.thai, {
      thai: item.thai,
      english: item.english || '',
      note: item.source || 'พจนานุกรมฯ ๒๕๕๔ / ศัพท์บัญญัติฯ',
    });
  }
  for (const item of seed.require_parenthesis) {
    reqParenMap.set(item.thai, {
      thai: item.thai,
      english: item.english || '',
      note: item.note || 'บังคับใส่วงเล็บภาษาอังกฤษครั้งแรก',
    });
  }

  for (const rawWord of watchList) {
    const entry = cache[rawWord];
    if (!entry) continue;
    const key = entry.thai || entry.english || rawWord;
    if (entry.verdict === 'NO_PARENTHESIS') {
      if (!reqParenMap.has(key)) {
        noParenMap.set(key, {
          thai: entry.thai || rawWord,
          english: entry.english || '',
          note: entry.reason,
        });
      }
    } else {
      if (!noParenMap.has(key)) {
        reqParenMap.set(key, {
          thai: entry.thai || rawWord,
          english: entry.english || '',
          note: entry.reason,
        });
      }
    }
  }

  const nowIct = getIctTimestamp();
  const lines = [
    '# คลังคำทับศัพท์ที่ตรวจสอบแล้วจาก ๓ เว็บไซต์สำนักงานราชบัณฑิตยสภา (ORST Verified Cache)',
    `Last Updated: ${nowIct}`,
    `อัปเดตล่าสุด: ${nowIct}`,
    'แหล่งตรวจสอบ: dictionary.orst.go.th | coined-word.orst.go.th | transliteration.orst.go.th (ใช้ดูรูปสะกดเท่านั้น ห้ามอ้างตัดวงเล็บ)',
    `จำนวนคำทั้งหมด: ${noParenMap.size + reqParenMap.size} คำ (หมวด ๑ ห้ามวงเล็บ: ${noParenMap.size} คำ | หมวด ๒ ต้องวงเล็บ: ${reqParenMap.size} คำ)`,
    '====================================================================',
    '',
    '## หมวด ๑: ตรวจสอบแล้วว่ามีคำทับศัพท์ไทยในพจนานุกรมฯ ๒๕๕๔ / ศัพท์บัญญัติฯ (ใช้ภาษาไทยล้วน ห้ามใส่วงเล็บภาษาอังกฤษ)',
  ];

  for (const item of noParenMap.values()) {
    const enPart = item.english ? ` [${item.english}]` : '';
    lines.push(`- ${item.thai}${enPart} | ห้ามใส่วงเล็บภาษาอังกฤษ | ${item.note}`);
  }

  lines.push('');
  lines.push('## หมวด ๒: ตรวจสอบแล้วว่ายังไม่มีในพจนานุกรมฯ ๒๕๕๔ / ศัพท์บัญญัติฯ หรือบังคับตามเกณฑ์สำนักฯ (ต้องใส่วงเล็บภาษาอังกฤษครั้งแรกของแต่ละระเบียบวาระ)');

  for (const item of reqParenMap.values()) {
    const formatted = item.english ? `${item.thai} (${item.english})` : item.thai;
    lines.push(`- ${formatted} | ต้องใส่วงเล็บภาษาอังกฤษครั้งแรกของวาระ | ${item.note}`);
  }

  const totalCount = noParenMap.size + reqParenMap.size;
  const outputPath = path.join(PUBLIC_DATA_DIR, 'orst_verified.txt');
  const result = safeWriteTextFile(outputPath, lines.join('\n') + '\n', {
    count: totalCount,
    minCount: 20,
    sourceName: 'orst_verified.txt',
  });

  updateManifest('orst_verified', {
    file: 'data/orst_verified.txt',
    count: totalCount,
    no_parenthesis_count: noParenMap.size,
    require_parenthesis_count: reqParenMap.size,
    status: result.warning ? 'warning_kept_previous' : 'ok',
    ...(result.written ? { last_updated_ict: nowIct } : {}),
  });

  return { totalCount, noParenCount: noParenMap.size, reqParenCount: reqParenMap.size, result };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--check' && args[1]) {
    verifyWordLive(args.slice(1).join(' '))
      .then((r) => console.log(JSON.stringify(r, null, 2)))
      .catch((err) => {
        console.error(err);
        process.exitCode = 1;
      });
  } else {
    syncOrstVerified()
      .then((res) => console.log('[orst] Done:', res))
      .catch((err) => {
        console.error('[orst] Fatal error:', err);
        process.exitCode = 1;
      });
  }
}

module.exports = {
  queryDictionary2554,
  queryCoinedWord,
  queryTransliteration,
  verifyWordLive,
  syncOrstVerified,
};
