const path = require('path');
const {
  PUBLIC_DATA_DIR,
  getIctTimestamp,
  sleep,
  decodeHtmlEntities,
  safeWriteTextFile,
  updateManifest,
} = require('./utils');

const BASE_URL = 'https://www.senate.go.th/view/1/%E0%B8%AA%E0%B8%A1%E0%B8%B2%E0%B8%8A%E0%B8%B4%E0%B8%81%E0%B8%A7%E0%B8%B8%E0%B8%92%E0%B8%B4%E0%B8%AA%E0%B8%A0%E0%B8%B2/TH-TH';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const MIN_SENATORS = 150;

async function fetchPage(pageNum) {
  const url = `${BASE_URL}?page=${pageNum}&perpage=16&keywords=&type=1`;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      console.warn(`[senate] page ${pageNum} attempt ${attempt} failed: ${err.message}`);
      await sleep(1000 * attempt);
    }
  }
  throw lastErr;
}

function parseTotalPages(html) {
  const match = html.match(/totalPages\s*:\s*(\d+)/i);
  return match ? parseInt(match[1], 10) : 13;
}

function parseSenatorsFromHtml(html) {
  const senators = [];
  // Match each .card_member.hovercard block
  const cardRegex = /<div\s+class="card_member\s+hovercard"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/gi;
  let match;
  while ((match = cardRegex.exec(html)) !== null) {
    const block = match[1];
    const titleMatch = block.match(/<div\s+class="title"[^>]*>([\s\S]*?)<\/div>/i);
    if (!titleMatch) continue;

    // Strip any inner HTML tags (e.g., <a>), decode entities, normalize spaces
    const rawName = decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();

    if (!rawName) continue;

    // Extract member number (เลขที่ XXX)
    const descMatch = block.match(/<div\s+class="desc"[^>]*>([\s\S]*?)<\/div>/i);
    let memberNo = '';
    if (descMatch) {
      const cleanDesc = decodeHtmlEntities(
        descMatch[1].replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ')
      )
        .replace(/\s+/g, ' ')
        .trim();
      const numMatch = cleanDesc.match(/เลขที่\s*([0-9๐-๙]+)/);
      if (numMatch) memberNo = numMatch[1];
    }

    // Format official Thai Senate proofreading name:
    // Preserve rank/title spacing and ensure double space between first/middle name and last name
    const parts = rawName.split(' ').filter(Boolean);
    let formattedName = rawName;
    if (parts.length >= 2) {
      // Last token is always the surname; join preceding tokens with single space, then double space before surname
      const surname = parts[parts.length - 1];
      const given = parts.slice(0, -1).join(' ');
      formattedName = `${given}  ${surname}`;
    }

    senators.push({
      memberNo,
      rawName,
      formattedName,
    });
  }
  return senators;
}

async function scrapeSenators() {
  console.log('[senate] Fetching page 1 to determine total pages...');
  const firstHtml = await fetchPage(1);
  const totalPages = parseTotalPages(firstHtml);
  console.log(`[senate] Detected totalPages = ${totalPages}`);

  const allSenators = [...parseSenatorsFromHtml(firstHtml)];

  for (let p = 2; p <= totalPages; p++) {
    await sleep(300);
    const html = await fetchPage(p);
    const items = parseSenatorsFromHtml(html);
    allSenators.push(...items);
  }

  // Deduplicate by rawName while preserving order
  const seen = new Set();
  const uniqueSenators = [];
  for (const s of allSenators) {
    if (!seen.has(s.rawName)) {
      seen.add(s.rawName);
      uniqueSenators.push(s);
    }
  }

  // Sort by memberNo ascending if present
  uniqueSenators.sort((a, b) => {
    const na = parseInt(a.memberNo || '9999', 10);
    const nb = parseInt(b.memberNo || '9999', 10);
    return na - nb;
  });

  const nowIct = getIctTimestamp();
  const lines = [
    '# รายชื่อสมาชิกวุฒิสภา (อัปเดตอัตโนมัติจากเว็บไซต์วุฒิสภา senate.go.th)',
    `Last Updated: ${nowIct}`,
    `อัปเดตล่าสุด: ${nowIct}`,
    `แหล่งอ้างอิง: https://www.senate.go.th/view/1/สมาชิกวุฒิสภา/TH-TH`,
    `จำนวนสมาชิกทั้งหมด: ${uniqueSenators.length} คน`,
    'หมายเหตุ: เว้นวรรค ๒ เคาะระหว่างชื่อตัว (หรือชื่อกลาง) กับนามสกุลตามหลักเกณฑ์การตรวจรายงานการประชุมวุฒิสภา',
    '====================================================================',
    '',
  ];

  uniqueSenators.forEach((s, idx) => {
    const num = s.memberNo ? `เลขที่ ${s.memberNo}` : `ลำดับ ${String(idx + 1).padStart(3, '0')}`;
    lines.push(`${num} | ${s.formattedName}`);
  });

  const outputPath = path.join(PUBLIC_DATA_DIR, 'senators.txt');
  const result = safeWriteTextFile(outputPath, lines.join('\n') + '\n', {
    count: uniqueSenators.length,
    minCount: MIN_SENATORS,
    sourceName: 'senators.txt',
  });

  updateManifest('senators', {
    file: 'data/senators.txt',
    count: uniqueSenators.length,
    status: result.warning ? 'warning_kept_previous' : 'ok',
    ...(result.written ? { last_updated_ict: nowIct } : {}),
    ...(result.warning ? { warning: result.warning } : {}),
  });

  return { count: uniqueSenators.length, sample: uniqueSenators.slice(0, 5), result };
}

if (require.main === module) {
  scrapeSenators()
    .then((res) => {
      console.log(`[senate] Done. Total = ${res.count}`);
      console.log('[senate] Sample:', res.sample.map((s) => `${s.memberNo}: ${s.formattedName}`).join(' | '));
    })
    .catch((err) => {
      console.error('[senate] Fatal error:', err);
      process.exitCode = 1;
    });
}

module.exports = { scrapeSenators };
