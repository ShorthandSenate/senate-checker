const fs = require('fs');
const path = require('path');
const {
  PUBLIC_DATA_DIR,
  CONFIG_DIR,
  getIctTimestamp,
  safeWriteTextFile,
  updateManifest,
} = require('./utils');

const LOCAL_RULES_MD = path.join(CONFIG_DIR, 'rules_update.md');

async function buildRules() {
  let body = '';
  let sourceLabel = 'config/rules_update.md';

  // Optional: If RULES_REMOTE_TXT_URL is set in environment (.env or GitHub Secrets), fetch live Google Doc/Sheet export
  const remoteUrl = process.env.RULES_REMOTE_TXT_URL;
  if (remoteUrl) {
    try {
      const res = await fetch(remoteUrl, { signal: AbortSignal.timeout(15000) });
      if (res.ok) {
        const text = (await res.text()).trim();
        if (text.length > 20) {
          body = text;
          sourceLabel = 'Remote Sync (Google Drive / Sheets)';
        }
      }
    } catch (err) {
      console.warn(`[rules] Remote fetch failed (${err.message}), falling back to local config/rules_update.md`);
    }
  }

  if (!body && fs.existsSync(LOCAL_RULES_MD)) {
    body = fs.readFileSync(LOCAL_RULES_MD, 'utf8').trim();
  }

  const nowIct = getIctTimestamp();
  const lines = [
    '# ประกาศและหลักเกณฑ์การตรวจรายงานการประชุมวุฒิสภา (อัปเดตเพิ่มเติม)',
    `Last Updated: ${nowIct}`,
    `อัปเดตล่าสุด: ${nowIct}`,
    `แหล่งข้อมูล: ${sourceLabel}`,
    '====================================================================',
    '',
    body,
    '',
  ];

  const nonEmptyLines = body.split(/\r?\n/).filter((l) => l.trim()).length;
  const outputPath = path.join(PUBLIC_DATA_DIR, 'rules_update.txt');
  const result = safeWriteTextFile(outputPath, lines.join('\n'), {
    count: nonEmptyLines,
    minCount: 1,
    sourceName: 'rules_update.txt',
  });

  updateManifest('rules_update', {
    file: 'data/rules_update.txt',
    count: nonEmptyLines,
    status: result.warning ? 'warning_kept_previous' : 'ok',
    ...(result.written ? { last_updated_ict: nowIct } : {}),
  });

  return { nonEmptyLines, result };
}

if (require.main === module) {
  buildRules()
    .then((r) => console.log('[rules] Done:', r))
    .catch((err) => {
      console.error('[rules] Fatal error:', err);
      process.exitCode = 1;
    });
}

module.exports = { buildRules };
