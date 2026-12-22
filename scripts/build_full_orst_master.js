const fs = require('fs');
const path = require('path');
const https = require('https');
const {
  PUBLIC_DATA_DIR,
  CACHE_DIR,
  getIctTimestamp,
  sleep,
  safeWriteTextFile,
  updateManifest,
} = require('./utils');
const { verifyWordLive } = require('./verify_orst');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const TRANSLIT_RAW_PATH = path.join(CACHE_DIR, 'orst_translit_all_raw.json');
const VERIFIED_CACHE_PATH = path.join(CACHE_DIR, 'orst_verified_cache.json');
const SEED_PATH = path.join(CACHE_DIR, 'orst_seed_words.json');
const KITWUT_TXT_PATH = path.join(PUBLIC_DATA_DIR, 'kitwut_terms.txt');

function httpsGetJsonInsecure(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        rejectUnauthorized: false,
        headers: { 'User-Agent': USER_AGENT },
        timeout: 20000,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(data) });
          } catch (e) {
            resolve({ status: res.statusCode, data: null });
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Request timeout')));
    req.on('error', reject);
  });
}

async function fetchAllTranslitWords() {
  if (fs.existsSync(TRANSLIT_RAW_PATH)) {
    const cached = JSON.parse(fs.readFileSync(TRANSLIT_RAW_PATH, 'utf8'));
    if (Array.isArray(cached) && cached.length > 5000) {
      console.log(`[translit-all] Loaded ${cached.length} cached raw terms from ${TRANSLIT_RAW_PATH}`);
      return cached;
    }
  }

  const countUrl =
    'https://transliteration.orst.go.th:9090/api/v1/searchlist/numberpage/100?search=&start=&end=&languageId=&categoryId=&mode=';
  const meta = await httpsGetJsonInsecure(countUrl);
  const totalPages = (meta.data && meta.data.page) || 89;
  const totalCount = (meta.data && meta.data.count) || 8811;
  console.log(`[translit-all] Fetching ${totalCount} entries across ${totalPages} pages from transliteration.orst.go.th ...`);

  const allItems = [];
  for (let p = 1; p <= totalPages; p += 5) {
    const pageBatch = [];
    for (let k = p; k < p + 5 && k <= totalPages; k++) pageBatch.push(k);
    const results = await Promise.all(
      pageBatch.map(async (pageNum) => {
        const url = `https://transliteration.orst.go.th:9090/api/v1/searchlist/page/100/${pageNum}?search=&start=&end=&languageId=&categoryId=&mode=`;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const r = await httpsGetJsonInsecure(url);
            if (r.status === 200 && Array.isArray(r.data)) return r.data;
          } catch (_) {}
          await sleep(500 * attempt);
        }
        return [];
      })
    );
    for (const arr of results) {
      for (const item of arr) {
        const rawAlpha = String(item.alphabet || '').trim();
        const thai = String(item.transcription || item.mean || '').trim();
        // Extract primary foreign word before comma (e.g., "visa, วีซา" -> "visa")
        const foreign = rawAlpha.split(',')[0].trim();
        if (!thai && !foreign) continue;
        allItems.push({
          english: foreign,
          thai,
          language: item.languageName || '',
          category: item.categoryName || '',
        });
      }
    }
    if (p % 25 === 1 || p + 5 > totalPages) {
      console.log(`[translit-all] Fetched pages up to ${Math.min(p + 4, totalPages)}/${totalPages} (${allItems.length} rows)`);
    }
    await sleep(150);
  }

  fs.writeFileSync(TRANSLIT_RAW_PATH, JSON.stringify(allItems, null, 2) + '\n', 'utf8');
  console.log(`[translit-all] Saved ${allItems.length} raw entries to ${TRANSLIT_RAW_PATH}`);
  return allItems;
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
      items.push({ english: parts[0], thai: parts[1] });
    }
  }
  return items;
}

async function buildFullOrstMaster() {
  const translitAll = await fetchAllTranslitWords();
  const kitwutTerms = loadKitwutTerms();
  const seed = fs.existsSync(SEED_PATH)
    ? JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'))
    : { no_parenthesis: [], require_parenthesis: [] };

  let cache = {};
  if (fs.existsSync(VERIFIED_CACHE_PATH)) {
    try {
      cache = JSON.parse(fs.readFileSync(VERIFIED_CACHE_PATH, 'utf8'));
    } catch (_) {}
  }

  // Deduplicate combined list by (english|||thai)
  const combinedMap = new Map();
  for (const kt of kitwutTerms) {
    const key = `${kt.english}|||${kt.thai}`;
    if (!combinedMap.has(key)) combinedMap.set(key, { english: kt.english, thai: kt.thai, origin: 'kitwut' });
  }
  for (const t of translitAll) {
    const key = `${t.english}|||${t.thai}`;
    if (!combinedMap.has(key)) combinedMap.set(key, { english: t.english, thai: t.thai, origin: 'orst_translit' });
  }

  const allEntries = Array.from(combinedMap.values());
  const toCheck = allEntries.filter((e) => !cache[`${e.english}|||${e.thai}`]);
  console.log(`[orst-master] Total unique combined terms: ${allEntries.length} | Uncached to verify: ${toCheck.length}`);

  const concurrency = 6;
  let done = 0;
  let noParenFound = 0;

  for (let i = 0; i < toCheck.length; i += concurrency) {
    const batch = toCheck.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map((item) =>
        verifyWordLive({ english: item.english, thai: item.thai }, { skipTranslitApi: true }).catch((err) => ({
          thai: item.thai,
          english: item.english,
          verdict: 'REQUIRE_PARENTHESIS',
          reason: `error: ${err.message}`,
          error: true,
        }))
      )
    );
    batch.forEach((item, idx) => {
      const r = results[idx];
      if (!r.error) {
        cache[`${item.english}|||${item.thai}`] = {
          thai: r.thai,
          english: r.english,
          verdict: r.verdict,
          reason: r.reason,
          dict_found: r.dict_found,
          coined_found: r.coined_found,
          coined_has_translit: r.coined_has_translit,
          checked_at_ict: r.checked_at_ict,
        };
        if (r.verdict === 'NO_PARENTHESIS') noParenFound++;
      }
    });
    done += batch.length;
    if (done % 250 === 0 || done === toCheck.length) {
      fs.writeFileSync(VERIFIED_CACHE_PATH, JSON.stringify(cache, null, 2) + '\n', 'utf8');
      console.log(`[orst-master] Verified ${done}/${toCheck.length} (new NO_PARENTHESIS: ${noParenFound})`);
    }
    await sleep(150);
  }

  // Build final master lists
  const noParenMap = new Map();
  const reqParenMap = new Map();

  for (const item of seed.no_parenthesis) {
    noParenMap.set(item.thai, { thai: item.thai, english: item.english || '', note: item.source });
  }
  for (const item of seed.require_parenthesis) {
    reqParenMap.set(item.thai, { thai: item.thai, english: item.english || '', note: item.note });
  }

  for (const item of allEntries) {
    const entry = cache[`${item.english}|||${item.thai}`];
    if (!entry) continue;
    const key = entry.thai || item.thai;
    if (noParenMap.has(key) || reqParenMap.has(key)) continue;
    if (entry.verdict === 'NO_PARENTHESIS') {
      noParenMap.set(key, { thai: entry.thai || item.thai, english: entry.english || item.english, note: entry.reason });
    } else {
      reqParenMap.set(key, { thai: entry.thai || item.thai, english: entry.english || item.english, note: entry.reason });
    }
  }

  const nowIct = getIctTimestamp();
  const totalCount = noParenMap.size + reqParenMap.size;

  // Compact master file designed specifically for attaching ONCE in Google AI Studio Prompt
  const lines = [
    '# คลังคำทับศัพท์ฉบับสมบูรณ์ (กิจวุฒิ ๑,๘๑๗ คำ + ฐานข้อมูลคำทับศัพท์ราชบัณฑิตฯ ๘,๘๑๑ คำ)',
    `Last Updated: ${nowIct}`,
    `อัปเดตล่าสุด: ${nowIct}`,
    'ตรวจสอบจริงทุกคำกับ: dictionary.orst.go.th (พจนานุกรมฯ ๒๕๕๔) และ coined-word.orst.go.th (ศัพท์บัญญัติ ๔๐ สาขาวิชา)',
    `จำนวนคำไม่ซ้ำทั้งหมด: ${totalCount} คำ (หมวด ๑ ห้ามวงเล็บ: ${noParenMap.size} คำ | หมวด ๒ ต้องวงเล็บ: ${reqParenMap.size} คำ)`,
    'คำแนะนำการใช้งาน: แนบไฟล์นี้ฝังไว้ใน Google AI Studio Prompt เพียงครั้งเดียวแล้วกด Save เพื่อความแม่นยำสูงสุด',
    '====================================================================',
    '',
    '## หมวด ๑: ใช้ภาษาไทยล้วน ห้ามใส่วงเล็บภาษาอังกฤษ (พบในพจนานุกรมฯ ๒๕๕๔ / ศัพท์บัญญัติฯ / บัญชีหลักสำนักฯ)',
  ];

  for (const item of noParenMap.values()) {
    const enPart = item.english ? ` [${item.english}]` : '';
    lines.push(`${item.thai}${enPart} | ${item.note}`);
  }

  lines.push('');
  lines.push('## หมวด ๒: ต้องใส่วงเล็บภาษาอังกฤษครั้งแรกของแต่ละระเบียบวาระ (ยังไม่มีรูปทับศัพท์ในพจนานุกรมฯ ๒๕๕๔ / ศัพท์บัญญัติฯ)');

  for (const item of reqParenMap.values()) {
    const formatted = item.english ? `${item.thai} (${item.english})` : item.thai;
    lines.push(formatted);
  }

  const outPath = path.join(PUBLIC_DATA_DIR, 'orst_full_master.txt');
  const res = safeWriteTextFile(outPath, lines.join('\n') + '\n', {
    count: totalCount,
    minCount: 2000,
    sourceName: 'orst_full_master.txt',
  });

  updateManifest('orst_full_master', {
    file: 'data/orst_full_master.txt',
    count: totalCount,
    no_parenthesis_count: noParenMap.size,
    require_parenthesis_count: reqParenMap.size,
    status: res.warning ? 'warning_kept_previous' : 'ok',
    ...(res.written ? { last_updated_ict: nowIct } : {}),
  });

  console.log(`[orst-master] DONE! Total=${totalCount}, NO_PAREN=${noParenMap.size}, REQ_PAREN=${reqParenMap.size}`);
}

if (require.main === module) {
  buildFullOrstMaster().catch((err) => {
    console.error('[orst-master] Fatal:', err);
    process.exitCode = 1;
  });
}

module.exports = { buildFullOrstMaster };
