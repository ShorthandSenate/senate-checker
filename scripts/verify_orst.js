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

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const SEED_PATH = path.join(CACHE_DIR, 'orst_seed_words.json');
const WATCH_PATH = path.join(CONFIG_DIR, 'watch_words.txt');
const VERIFIED_CACHE_PATH = path.join(CACHE_DIR, 'orst_verified_cache.json');
const KITWUT_TXT_PATH = path.join(PUBLIC_DATA_DIR, 'kitwut_terms.txt');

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
    req.on('timeout', () => req.destroy(new Error('Request timeout')));
    req.on('error', reject);
  });
}

async function fetchWithRetry(url, options, retries = 2) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (i < retries) await sleep(600 * (i + 1));
    }
  }
  throw lastErr;
}

async function queryDictionary2554(word) {
  if (!word) return { found: false, entries: [] };
  try {
    const html = await fetchWithRetry('https://dictionary.orst.go.th/func_lookup.php', {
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
    });
    if (html.includes('ไม่พบคำศัพท์')) {
      return { found: false, entries: [] };
    }
    const entries = [];
    const panelRegex =
      /<div\s+class="panel-heading"[^>]*>[\s\S]*?<b>([\s\S]*?)<\/b>[\s\S]*?<div\s+class="panel-body"[^>]*>([\s\S]*?)<\/div>/gi;
    let m;
    while ((m = panelRegex.exec(html)) !== null) {
      const headword = stripHtml(m[1]);
      const definition = stripHtml(m[2]);
      if (headword) entries.push({ headword, definition });
    }
    return { found: entries.length > 0, entries };
  } catch (err) {
    return { found: false, entries: [], error: err.message };
  }
}

async function queryCoinedWord(word) {
  if (!word) return { found: false, entries: [] };
  try {
    const html = await fetchWithRetry('https://coined-word.orst.go.th/func_lookup.php', {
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
    });
    if (html.includes('ไม่พบคำศัพท์')) {
      return { found: false, entries: [] };
    }
    const entries = [];
    const panelRegex =
      /<div\s+class="panel-heading"[^>]*>[\s\S]*?<b>([\s\S]*?)<\/b>[\s\S]*?<div\s+class="panel-body"[^>]*>([\s\S]*?)<\/div>/gi;
    let m;
    while ((m = panelRegex.exec(html)) !== null) {
      const domain = stripHtml(m[1]);
      const bodyText = stripHtml(m[2]);
      if (domain || bodyText) {
        entries.push({ domain, text: bodyText });
      }
    }
    return { found: entries.length > 0, entries };
  } catch (err) {
    return { found: false, entries: [], error: err.message };
  }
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
    const exact = entries.filter((e) => {
      const tokens = e.alphabet.split(',').map((t) => t.trim().toLowerCase());
      return tokens.includes(lowerQ) || e.transcription.toLowerCase() === lowerQ;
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

function loadKitwutTerms() {
  if (!fs.existsSync(KITWUT_TXT_PATH)) return [];
  const lines = fs.readFileSync(KITWUT_TXT_PATH, 'utf8').split(/\r?\n/);
  const items = [];
  for (const line of lines) {
    if (
      !line.trim() ||
      line.startsWith('#') ||
      line.startsWith('=') ||
      line.startsWith('Last Updated:') ||
      line.startsWith('อัปเดตล่าสุด:') ||
      line.startsWith('แหล่งอ้างอิง:') ||
      line.startsWith('จำนวนคำทับศัพท์') ||
      line.startsWith('รูปแบบ:')
    ) {
      continue;
    }
    const parts = line.split('|').map((s) => s.trim());
    if (parts.length >= 2 && parts[0] && parts[1]) {
      items.push({
        english: parts[0],
        thai: parts[1],
        kitwutNote: parts[2] ? parts[2].replace(/^หมายเหตุ:\s*/, '') : '',
      });
    }
  }
  return items;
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

/**
 * Verify a single word against ORST websites using exact Thai Senate rules:
 * - Rule 1 (NO_PARENTHESIS): Found in dictionary.orst.go.th OR coined-word.orst.go.th WITH explicit Thai transliteration.
 * - Rule 2 (REQUIRE_PARENTHESIS): Not found in either, OR coined-word.orst.go.th only provides a Thai translation.
 * - Rule 3: transliteration.orst.go.th is ONLY for official Thai spelling reference, NEVER used to remove parentheses.
 */
async function verifyWordLive(inputRaw, { skipTranslitApi = false } = {}) {
  let thai = '';
  let english = '';
  if (typeof inputRaw === 'string') {
    const parts = inputRaw
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean);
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

  let translitRes = { found: false, entries: [] };
  if (!skipTranslitApi || !thai) {
    const translitQuery = english || thai;
    translitRes = await queryTransliteration(translitQuery);
  }
  const officialThaiSpelling =
    thai ||
    (translitRes.exactFound && translitRes.entries[0] ? translitRes.entries[0].transcription : '') ||
    (translitRes.entries[0] ? translitRes.entries[0].transcription : '');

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

  // Query dictionary.orst.go.th and coined-word.orst.go.th in parallel
  const [dictRes, coinedRes] = await Promise.all([
    officialThaiSpelling ? queryDictionary2554(officialThaiSpelling) : Promise.resolve({ found: false, entries: [] }),
    queryCoinedWord(english || officialThaiSpelling),
  ]);

  let coinedHasTransliteration = false;
  let coinedMatchDomain = '';
  if (coinedRes.found && officialThaiSpelling) {
    // Check if any coined-word entry explicitly lists the Thai transliteration form
    const cleanThai = officialThaiSpelling.replace(/\s+/g, '');
    const matchedEntry = coinedRes.entries.find((e) => e.text.replace(/\s+/g, '').includes(cleanThai));
    if (matchedEntry) {
      coinedHasTransliteration = true;
      coinedMatchDomain = matchedEntry.domain;
    }
  }

  let verdict = 'REQUIRE_PARENTHESIS';
  let reason = '';

  if (seedReqParen) {
    // Official Senate override (e.g., แก๊ง, บุฟเฟต์, บูติก) takes precedence
    verdict = 'REQUIRE_PARENTHESIS';
    reason = seedReqParen.note;
  } else if (dictRes.found) {
    verdict = 'NO_PARENTHESIS';
    reason = `พจนานุกรมฯ ๒๕๕๔ (${dictRes.entries[0].headword})`;
  } else if (coinedHasTransliteration) {
    verdict = 'NO_PARENTHESIS';
    reason = `ศัพท์บัญญัติฯ (${coinedMatchDomain || '๔๐ สาขาวิชา'})`;
  } else if (seedNoParen) {
    verdict = 'NO_PARENTHESIS';
    reason = `บัญชีหลักสำนักฯ (${seedNoParen.source})`;
  } else if (coinedRes.found && !coinedHasTransliteration) {
    verdict = 'REQUIRE_PARENTHESIS';
    const sampleTrans = coinedRes.entries
      .slice(0, 1)
      .map((e) => e.text.replace(new RegExp(`^${english.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'i'), '').trim())
      .join('');
    reason = `ศัพท์บัญญัติฯ มีเฉพาะคำแปล (${sampleTrans.slice(0, 60)})`;
  } else {
    verdict = 'REQUIRE_PARENTHESIS';
    reason = 'ไม่พบในพจนานุกรมฯ ๒๕๕๔/ศัพท์บัญญัติฯ';
  }

  return {
    thai:
      officialThaiSpelling ||
      thai ||
      (seedNoParen && seedNoParen.thai) ||
      (seedReqParen && seedReqParen.thai) ||
      '',
    english:
      english ||
      (seedNoParen && seedNoParen.english) ||
      (seedReqParen && seedReqParen.english) ||
      '',
    verdict,
    verdict_th:
      verdict === 'NO_PARENTHESIS'
        ? 'ใช้ภาษาไทยล้วน ไม่ต้องใส่วงเล็บภาษาอังกฤษ'
        : 'ต้องใส่วงเล็บภาษาอังกฤษครั้งแรกของแต่ละระเบียบวาระ',
    reason,
    dict_found: dictRes.found,
    coined_found: coinedRes.found,
    coined_has_translit: coinedHasTransliteration,
    sources: skipTranslitApi
      ? undefined
      : {
          dictionary_2554: dictRes,
          coined_word: { ...coinedRes, has_transliteration: coinedHasTransliteration },
          transliteration_ref_only: translitRes,
        },
    checked_at_ict: getIctTimestamp(),
  };
}

async function syncOrstVerified({ forceRecheckAll = false, concurrency = 4 } = {}) {
  const seed = loadSeedWords();
  const watchList = loadWatchWords();
  const kitwutTerms = loadKitwutTerms();
  const cache = loadCache();

  // Build work queue: all Kitwut terms + all watch_words
  const workItems = [];
  for (const kt of kitwutTerms) {
    const cacheKey = `${kt.english}|||${kt.thai}`;
    if (forceRecheckAll || !cache[cacheKey]) {
      workItems.push({ cacheKey, input: kt, skipTranslitApi: true });
    }
  }
  for (const rawWord of watchList) {
    if (forceRecheckAll || !cache[rawWord]) {
      workItems.push({ cacheKey: rawWord, input: rawWord, skipTranslitApi: false });
    }
  }

  if (workItems.length > 0) {
    console.log(`[orst] Cross-verifying ${workItems.length} uncached terms against dictionary.orst.go.th & coined-word.orst.go.th ...`);
    let done = 0;
    let foundNoParen = 0;
    for (let i = 0; i < workItems.length; i += concurrency) {
      const batch = workItems.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map((item) =>
          verifyWordLive(item.input, { skipTranslitApi: item.skipTranslitApi }).catch((err) => ({
            thai: typeof item.input === 'object' ? item.input.thai : item.input,
            english: typeof item.input === 'object' ? item.input.english : '',
            verdict: 'REQUIRE_PARENTHESIS',
            reason: `ตรวจสอบไม่สำเร็จชั่วคราว (${err.message})`,
            error: true,
          }))
        )
      );
      batch.forEach((item, idx) => {
        const res = results[idx];
        if (!res.error) {
          cache[item.cacheKey] = {
            thai: res.thai,
            english: res.english,
            verdict: res.verdict,
            reason: res.reason,
            dict_found: res.dict_found,
            coined_found: res.coined_found,
            coined_has_translit: res.coined_has_translit,
            checked_at_ict: res.checked_at_ict,
          };
          if (res.verdict === 'NO_PARENTHESIS') foundNoParen++;
        }
      });
      done += batch.length;
      if (done % 100 === 0 || done === workItems.length) {
        saveCache(cache);
        console.log(`[orst] Progress: ${done}/${workItems.length} verified (found NO_PARENTHESIS so far: ${foundNoParen})`);
      }
      await sleep(250);
    }
    saveCache(cache);
  } else {
    console.log(`[orst] All ${kitwutTerms.length} Kitwut terms + ${watchList.length} watch words are already cached.`);
  }

  // Merge: Seed rules first (official Senate overrides), then Kitwut verified cache, then Watch words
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

  // Add all verified Kitwut terms
  for (const kt of kitwutTerms) {
    const cacheKey = `${kt.english}|||${kt.thai}`;
    const entry = cache[cacheKey];
    if (!entry) continue;
    const key = entry.thai || kt.thai;
    if (noParenMap.has(key) || reqParenMap.has(key)) continue;
    if (entry.verdict === 'NO_PARENTHESIS') {
      noParenMap.set(key, {
        thai: entry.thai || kt.thai,
        english: entry.english || kt.english,
        note: entry.reason,
      });
    } else {
      reqParenMap.set(key, {
        thai: entry.thai || kt.thai,
        english: entry.english || kt.english,
        note: entry.reason,
      });
    }
  }

  // Add watch words
  for (const rawWord of watchList) {
    const entry = cache[rawWord];
    if (!entry) continue;
    const key = entry.thai || entry.english || rawWord;
    if (noParenMap.has(key) || reqParenMap.has(key)) continue;
    if (entry.verdict === 'NO_PARENTHESIS') {
      noParenMap.set(key, {
        thai: entry.thai || rawWord,
        english: entry.english || '',
        note: entry.reason,
      });
    } else {
      reqParenMap.set(key, {
        thai: entry.thai || rawWord,
        english: entry.english || '',
        note: entry.reason,
      });
    }
  }

  const nowIct = getIctTimestamp();
  const totalCount = noParenMap.size + reqParenMap.size;
  const lines = [
    '# คลังคำทับศัพท์ที่ตรวจสอบจริงครบถ้วนจากพจนานุกรมฯ ๒๕๕๔ และศัพท์บัญญัติ ๔๐ สาขาวิชา (ORST Full Verified Cache)',
    `Last Updated: ${nowIct}`,
    `อัปเดตล่าสุด: ${nowIct}`,
    'แหล่งตรวจสอบจริง: dictionary.orst.go.th | coined-word.orst.go.th | transliteration.orst.go.th (ใช้ดูรูปสะกดเท่านั้น ห้ามอ้างตัดวงเล็บ)',
    `จำนวนคำที่ตรวจสอบแล้วทั้งหมด: ${totalCount} คำ (หมวด ๑ ห้ามวงเล็บ: ${noParenMap.size} คำ | หมวด ๒ ต้องวงเล็บ: ${reqParenMap.size} คำ)`,
    '====================================================================',
    '',
    '## หมวด ๑: ตรวจสอบแล้วว่ามีคำทับศัพท์ไทยในพจนานุกรมฯ ๒๕๕๔ / ศัพท์บัญญัติฯ (ใช้ภาษาไทยล้วน ห้ามใส่วงเล็บภาษาอังกฤษ)',
  ];

  for (const item of noParenMap.values()) {
    const enPart = item.english ? ` [${item.english}]` : '';
    lines.push(`- ${item.thai}${enPart} | ${item.note}`);
  }

  lines.push('');
  lines.push(
    '## หมวด ๒: ตรวจสอบแล้วว่ายังไม่มีรูปทับศัพท์ในพจนานุกรมฯ ๒๕๕๔ / ศัพท์บัญญัติฯ หรือบังคับตามเกณฑ์สำนักฯ (ต้องใส่วงเล็บภาษาอังกฤษครั้งแรกของแต่ละระเบียบวาระ)'
  );

  for (const item of reqParenMap.values()) {
    const formatted = item.english ? `${item.thai} (${item.english})` : item.thai;
    const extra = item.note && !item.note.startsWith('ไม่พบในพจนานุกรม') ? ` | ${item.note}` : '';
    lines.push(`- ${formatted}${extra}`);
  }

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
