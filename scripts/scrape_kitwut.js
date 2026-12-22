const path = require('path');
const {
  PUBLIC_DATA_DIR,
  getIctTimestamp,
  safeWriteTextFile,
  updateManifest,
  loadPlaywright,
} = require('./utils');

const KITWUT_URL =
  'https://script.google.com/macros/s/AKfycbys0Za-MFF-_t3fTAZalfpBlGGmN-DmA6492verjmoQX7T7m_F4MdB-hlhat4FiuoWm/exec';
const MIN_TERMS = 10;

async function scrapeKitwut() {
  const { chromium } = loadPlaywright();
  console.log('[kitwut] Launching headless Chromium to extract Tabulator dataset...');

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: 'th-TH',
    });
    const page = await context.newPage();

    // Backup capture: the page itself calls console.log(tableData) inside the inner iframe
    let consoleCaptured = null;
    page.on('console', async (msg) => {
      if (consoleCaptured) return;
      try {
        for (const arg of msg.args()) {
          const val = await arg.jsonValue();
          if (Array.isArray(val) && val.length >= MIN_TERMS && val[0] && typeof val[0] === 'object') {
            consoleCaptured = val;
            break;
          }
        }
      } catch (_) {}
    });

    await page.goto(KITWUT_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });

    // Wait up to 30 seconds for the nested userHtmlFrame to load Tabulator data
    let rows = [];
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (consoleCaptured && consoleCaptured.length >= MIN_TERMS) {
        rows = consoleCaptured;
        break;
      }
      for (const frame of page.frames()) {
        try {
          const data = await frame.evaluate(() => {
            if (typeof Tabulator !== 'undefined' && typeof Tabulator.findTable === 'function') {
              const tables = Tabulator.findTable('#example-table');
              if (tables && tables.length > 0) {
                const d = tables[0].getData();
                if (Array.isArray(d) && d.length > 0) return d;
              }
            }
            return null;
          });
          if (Array.isArray(data) && data.length >= MIN_TERMS) {
            rows = data;
            break;
          }
        } catch (_) {}
      }
      if (rows.length >= MIN_TERMS) break;
      await page.waitForTimeout(1000);
    }

    // Normalize and clean rows
    const cleaned = [];
    const seen = new Set();
    for (const r of rows) {
      const en = String(r['ภาษาอังกฤษ'] || r.english || '').replace(/\s+/g, ' ').trim();
      const th = String(r['คำทับศัพท์ภาษาไทย'] || r.thai || '').replace(/\s+/g, ' ').trim();
      const note = String(r['หมายเหตุ'] || r.note || '').replace(/\s+/g, ' ').trim();
      if (!en && !th) continue;
      const key = `${en}|||${th}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push({ en, th, note });
    }

    const nowIct = getIctTimestamp();
    const lines = [
      '# ฐานข้อมูลคำทับศัพท์ภาษาอังกฤษ คณะอนุกรรมาธิการตรวจรายงานการประชุมวุฒิสภา (กิจวุฒิ)',
      `Last Updated: ${nowIct}`,
      `อัปเดตล่าสุด: ${nowIct}`,
      `แหล่งอ้างอิง: ${KITWUT_URL}`,
      `จำนวนคำทับศัพท์ทั้งหมด: ${cleaned.length} รายการ`,
      'รูปแบบ: ภาษาอังกฤษ | คำทับศัพท์ภาษาไทย | หมายเหตุ',
      '====================================================================',
      '',
    ];

    for (const item of cleaned) {
      const notePart = item.note ? ` | หมายเหตุ: ${item.note}` : '';
      lines.push(`${item.en} | ${item.th}${notePart}`);
    }

    const outputPath = path.join(PUBLIC_DATA_DIR, 'kitwut_terms.txt');
    const result = safeWriteTextFile(outputPath, lines.join('\n') + '\n', {
      count: cleaned.length,
      minCount: MIN_TERMS,
      sourceName: 'kitwut_terms.txt',
    });

    updateManifest('kitwut_terms', {
      file: 'data/kitwut_terms.txt',
      count: cleaned.length,
      status: result.warning ? 'warning_kept_previous' : 'ok',
      ...(result.written ? { last_updated_ict: nowIct } : {}),
      ...(result.warning ? { warning: result.warning } : {}),
    });

    return { count: cleaned.length, sample: cleaned.slice(0, 5), result };
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  scrapeKitwut()
    .then((res) => {
      console.log(`[kitwut] Done. Total = ${res.count}`);
      console.log('[kitwut] Sample:', res.sample.map((s) => `${s.en} -> ${s.th}${s.note ? ` (${s.note})` : ''}`).join(' | '));
    })
    .catch((err) => {
      console.error('[kitwut] Fatal error:', err);
      process.exitCode = 1;
    });
}

module.exports = { scrapeKitwut };
