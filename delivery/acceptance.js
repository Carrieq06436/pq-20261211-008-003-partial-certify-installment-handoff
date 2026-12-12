import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {openLedger} from '../ledger/store.js';
import {workshopServer} from '../ledger/http.js';
import {loadManifest} from './build.js';
import {journey} from './journey.js';
import {cpuRate, handset, meter, network} from './measure.js';

async function compare(browser, variant, manifest) {
  let elapsedTicks = 0;
  const ledger = openLedger(':memory:', () => new Date(Date.UTC(2026, 11, 11, 2, 0, elapsedTicks++)));
  const server = workshopServer(ledger, resolve('dist', variant));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'http://127.0.0.1:' + server.address().port;
  const context = await browser.newContext({...handset, baseURL: host});
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const stats = await meter(context, page, manifest.chunks);
    const result = await journey(page, host, stage => stats.capture(stage));
    const measured = await stats.finish();
    return {variant, result, ...measured};
  } finally {
    await context.close();
    const stopped = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await stopped;
    ledger.close();
  }
}

function names(checkpoint) {
  return checkpoint.js.map(entry => entry.feature).sort();
}

function byStage(stages, name) {
  return stages.find(stage => stage.stage === name);
}

function budget(single, split) {
  const fullStart = byStage(single.stages, 'first_board');
  const splitStart = byStage(split.stages, 'first_board');
  assert.ok(splitStart.jsWireBytes <= 16800,
    `拆包首屏传输字节 ${splitStart.jsWireBytes} 超过 16800`);
  assert.ok(splitStart.jsBodyBytes <= fullStart.jsBodyBytes * 0.82,
    `拆包首屏正文 ${splitStart.jsBodyBytes} 未比整包 ${fullStart.jsBodyBytes} 精简 18%`);
  for (const stage of single.stages) {
    assert.equal(stage.unexpectedLayoutShift <= 0.02, true, stage.stage + ' 布局偏移超限');
  }
  for (const stage of split.stages) {
    assert.equal(stage.unexpectedLayoutShift <= 0.02, true, stage.stage + ' 布局偏移超限');
  }
}

function assertSplit(single, split) {
  const fullStart = byStage(single.stages, 'first_board');
  const splitStart = byStage(split.stages, 'first_board');
  assert.deepEqual(names(fullStart), ['entry.js']);
  assert.deepEqual(names(splitStart), ['entry.js']);
  assert.ok(splitStart.jsBodyBytes < fullStart.jsBodyBytes * 0.82,
    '拆包首屏实际 JS 正文应至少减少 18%');
  assert.ok(splitStart.jsWireBytes < fullStart.jsWireBytes, '首屏传输字节应减少');
  for (const stage of single.stages.filter(item => item.stage !== 'first_board')) {
    assert.equal(stage.js.length, 0, '整包不应再按需加载代码');
  }
  assert.equal(byStage(split.stages, 'common_work_completed').js.length, 0);
  assert.ok(names(byStage(split.stages, 'first_trace')).includes('trace.js'), '追溯代码须到打开追溯时加载');
  assert.ok(names(byStage(split.stages, 'first_handoff')).includes('handoffs.js'), '交接代码须到打开交接时加载');
  assert.ok(names(byStage(split.stages, 'makeup_reserved')).length === 0, '补做备料不应加载额外入口代码');
  assert.ok(names(byStage(split.stages, 'first_materials')).includes('materials.js'), '材料代码须到打开材料时加载');
  assert.equal(byStage(split.stages, 'final_trace').js.length, 0, '相同页面再次打开无需加载代码');
  budget(single, split);
}

const manifest = await loadManifest();
const executablePath = process.env.WORKSHOP_CHROMIUM ?? chromium.executablePath();
assert.ok(existsSync(executablePath), '预装 Chromium 不存在');
const browser = await chromium.launch({executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage']});
try {
  const results = [];
  for (const variant of ['single', 'split']) {
    results.push(await compare(browser, variant, manifest[variant]));
  }
  const [single, split] = results;
  assert.deepEqual(split.result, single.result, '整包和拆包办理及同版导出结果不同');
  assertSplit(single, split);
  const {report, prior, lots} = split.result;
  console.log(JSON.stringify({
    browser: browser.version(),
    viewport: handset.viewport,
    network,
    cpuRate,
    measured: results.map(({variant, stages, executed}) => ({variant, stages, executed})),
    business: {
      order: report.order.id, phase: report.order.phase, revision: report.revision,
      attempts: report.attempts.map(item => ({
        id: item.id, status: item.status, lot: item.material.lotId,
        pieces: item.pieces, qualified: item.qualified, returned: item.returned, signed: item.signed,
      })),
      progress: {qualified: report.qualified, signed: report.signed, shortfall: report.shortfall},
      deliveries: report.deliveries.map(batch => ({receipt: batch.receipt, pieces: batch.pieces})),
      historic: {revision: prior.revision, phase: prior.order.phase},
      materials: lots.slice(0, 2),
    },
  }, null, 2));
} finally {
  await browser.close();
}
