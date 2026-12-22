const { scrapeSenators } = require('./scrape_senators');
const { scrapeKitwut } = require('./scrape_kitwut');
const { syncOrstVerified } = require('./verify_orst');
const { buildRules } = require('./build_rules');

async function runStep(name, fn) {
  console.log(`\n==================== ${name} ====================`);
  try {
    const res = await fn();
    return { name, ok: true, res };
  } catch (err) {
    console.error(`[ERROR] ${name} failed:`, err.message);
    return { name, ok: false, error: err.message };
  }
}

async function syncAll() {
  const results = [];
  results.push(await runStep('1. Senate Roster (senate.go.th)', () => scrapeSenators()));
  results.push(await runStep('2. Kitwut Terms (Google Apps Script)', () => scrapeKitwut()));
  results.push(await runStep('3. ORST Verified Cache (3 ORST Sites)', () => syncOrstVerified()));
  results.push(await runStep('4. Supplementary Rules', () => buildRules()));

  console.log('\n==================== SYNC SUMMARY ====================');
  for (const r of results) {
    console.log(`${r.ok ? '✅' : '⚠️'} ${r.name}: ${r.ok ? 'OK' : r.error}`);
  }
  const anyHardFail = results.every((r) => !r.ok);
  if (anyHardFail) {
    process.exitCode = 1;
  }
  return results;
}

if (require.main === module) {
  syncAll();
}

module.exports = { syncAll };
