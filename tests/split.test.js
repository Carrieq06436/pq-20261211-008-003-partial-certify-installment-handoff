import assert from 'node:assert/strict';
import test from 'node:test';
import {amounts} from '../workshop/inventory.js';
import {board, detail, trace, traceCsv, transfers} from '../ledger/views.js';
import {checkFloor} from '../ledger/consistency.js';
import {approved, checking, reserved, state} from './support.js';

function partial(context, options = {}, accepted = 1) {
  const orderId = reserved(context, options);
  context.next('start', {orderId, operator: '分件岗'});
  context.next('conclude', {orderId, outcome: 'made'});
  const pieces = context.read().orders[orderId].pieces;
  context.next('inspect', {
    orderId, inspector: '分件检验', qualified: accepted, returned: pieces - accepted,
    criteria: {尺寸: accepted === pieces, 边缘: accepted === pieces}, note: '部分退回',
  });
  return orderId;
}

test('终检按件核定合格与退回，原试次耗料如实保留', t => {
  const app = state(t);
  const orderId = partial(app, {pieces: 4}, 3);
  const floor = app.read();
  const order = floor.orders[orderId];
  assert.equal(order.phase, 'partial');
  assert.deepEqual(
    [order.attempts[0].inspection.qualified, order.attempts[0].inspection.returned],
    [3, 1]);
  assert.equal(order.attempts[0].status, 'partial');
  assert.equal(amounts(floor.lots['B-21']).consumed, 8);
  assert.equal(floor.lots['B-21'].reserved[orderId + '/1'], undefined);
  const progress = trace(floor, orderId);
  assert.equal(progress.qualified, 3);
  assert.equal(progress.shortfall, 1);
  assert.equal(progress.consumption, 8);
  assert.deepEqual(progress.attempts.map(item => [item.pieces, item.qualified, item.returned]),
    [[4, 3, 1]]);
  assert.doesNotThrow(() => checkFloor(floor));
  const work = detail(floor, orderId);
  assert.equal(work.planPieces, 1);
  assert.deepEqual(work.actions.includes('plan'), true);
  assert.deepEqual(work.actions.includes('handoff'), true);
  assert.deepEqual(work.lotOptions.map(item => item.quantity), [2, 2]);
});

test('分件终检必须与试制件数配平且退回须有说明', t => {
  const app = state(t);
  const orderId = checking(app);
  const before = app.read();
  for (const input of [
    {qualified: 3, returned: 0},
    {qualified: 1, returned: 0},
    {qualified: -1, returned: 3},
    {qualified: 2, returned: -1},
  ]) {
    assert.throws(() => app.next('inspect', {
      orderId, inspector: '核验', criteria: {尺寸: true, 边缘: true}, ...input,
    }), {code: 'invalid_input'});
  }
  assert.deepEqual(app.read(), before);
  app.next('inspect', {
    orderId, inspector: '核验', criteria: {尺寸: true, 边缘: false}, qualified: 1, returned: 1,
    note: '一件边缘毛刺',
  });
  assert.equal(app.read().orders[orderId].attempts[0].inspection.note, '一件边缘毛刺');
  const mismatch = state(t);
  const other = checking(mismatch);
  assert.throws(() => mismatch.next('inspect', {
    orderId: other, inspector: '核验', criteria: {尺寸: true, 边缘: false}, qualified: 2, returned: 0,
    note: '与检验项矛盾',
  }), {code: 'invalid_input'});
});

test('合格余件可分次签收，累计不得超过累计合格件数', t => {
  const app = state(t);
  const orderId = partial(app, {pieces: 4}, 3);
  assert.throws(() => app.next('handoff', {
    orderId, recipient: '保管', location: '暗室', receipt: 'B-1', pieces: 4,
  }), {code: 'handoff_blocked'});
  app.next('handoff', {orderId, recipient: '保管', location: '暗室', receipt: 'B-1', pieces: 1});
  let floor = app.read();
  assert.equal(floor.orders[orderId].phase, 'partial');
  assert.equal(floor.orders[orderId].attempts[0].status, 'partial');
  assert.equal(transfers(floor).items[0].signed, 1);
  assert.equal(transfers(floor).items[0].outstanding, 2);
  app.next('handoff', {orderId, recipient: '保管', location: '暗室', receipt: 'B-2', pieces: 2});
  floor = app.read();
  assert.equal(floor.orders[orderId].attempts[0].status, 'partial');
  assert.equal(floor.orders[orderId].attempts[0].handoff.pieces, 3);
  assert.deepEqual(transfers(floor).items[0].batches.map(batch => [batch.receipt, batch.pieces]),
    [['B-1', 1], ['B-2', 2]]);
  assert.throws(() => app.next('handoff', {
    orderId, recipient: '保管', location: '暗室', receipt: 'B-3', pieces: 1,
  }), {code: 'phase_conflict'});
  assert.equal(board(floor).orders[0].shortfall, 1);
  assert.equal(board(floor).orders[0].signed, 3);
  const report = trace(floor, orderId);
  assert.deepEqual(report.deliveries.map(batch => batch.receipt), ['B-1', 'B-2']);
  assert.equal(report.signed, 3);
  assert.match(traceCsv(report), /"B-2"/u);
});

test('工单面板与追溯公开各试次分件与分批签收明细', t => {
  const app = state(t);
  const orderId = partial(app, {pieces: 4}, 3);
  app.next('handoff', {orderId, recipient: '保管', location: '暗室', receipt: 'R-1', pieces: 2});
  const floor = app.read();
  const summary = board(floor).orders.find(order => order.id === orderId);
  assert.equal(summary.pieces, 4);
  assert.equal(summary.qualified, 3);
  assert.equal(summary.signed, 2);
  assert.equal(summary.shortfall, 1);
  assert.deepEqual(summary.receipts, ['R-1']);
  const work = detail(floor, orderId);
  assert.deepEqual(work.attempts.map(item =>
    [item.pieces, item.qualified, item.returned, item.signed, item.receipts]), [[4, 3, 1, 2, ['R-1']]]);
  assert.deepEqual(work.deliveries.map(batch => [batch.receipt, batch.pieces]), [['R-1', 2]]);
  assert.equal(work.planPieces, 1);
  const report = trace(floor, orderId);
  assert.equal(report.attempts[0].receipts[0], 'R-1');
  assert.equal(report.deliveries[0].allocations[0].pieces, 2);
  const csv = traceCsv(report);
  assert.match(csv, /"4","3","1","2","1"/u);
  assert.match(csv, /"R-1","4","","","","2","1"/u);
});

test('签收编号跨单唯一并对空白清零', t => {
  const app = state(t);
  const first = approved(app);
  app.next('handoff', {orderId: first, recipient: '黎老师', location: '展品仓', receipt: 'ZX-3', pieces: 2});
  const second = approved(app, {title: '第二个外壳'});
  assert.throws(() => app.next('handoff', {
    orderId: second, recipient: '胡老师', location: '展品仓', receipt: ' ZX-3 ',
  }), {code: 'receipt_used'});
});

test('补做按剩余欠件备料与开工，历史耗料不被冲销', t => {
  const app = state(t);
  const orderId = partial(app, {pieces: 4}, 3);
  app.next('plan', {orderId, stationId: 'M-02', lotId: 'B-22'});
  let floor = app.read();
  assert.equal(floor.lots['B-22'].reserved[orderId + '/2'], 2);
  assert.equal(amounts(floor.lots['B-21']).consumed, 8);
  app.next('start', {orderId, operator: '补做岗'});
  floor = app.read();
  assert.equal(floor.lots['B-22'].consumed, 2);
  assert.equal(floor.lots['B-21'].consumed, 8);
  assert.equal(floor.lots['B-21'].received - floor.lots['B-21'].consumed >= 0, true);
  app.next('conclude', {orderId, outcome: 'made'});
  app.next('inspect', {
    orderId, inspector: '核验', criteria: {尺寸: true, 边缘: true}, qualified: 1, returned: 0,
  });
  floor = app.read();
  assert.equal(floor.orders[orderId].phase, 'accepted');
  assert.equal(trace(floor, orderId).qualified, 4);
  assert.equal(trace(floor, orderId).consumption, 10);
  assert.doesNotThrow(() => checkFloor(floor));
});

test('补做试次在途时既有合格余件仍可分次签收', t => {
  const app = state(t);
  const orderId = partial(app, {pieces: 4}, 3);
  app.next('plan', {orderId, stationId: 'M-02', lotId: 'B-22'});
  let floor = app.read();
  assert.equal(floor.orders[orderId].phase, 'reserved');
  assert.deepEqual(detail(floor, orderId).actions.includes('handoff'), true);
  app.next('handoff', {orderId, recipient: '保管', location: '暗室', receipt: 'C-1', pieces: 1});
  floor = app.read();
  assert.equal(floor.orders[orderId].phase, 'reserved');
  assert.equal(floor.orders[orderId].attempts[0].signed ?? 0, 0);
  app.next('start', {orderId, operator: '补做岗'});
  floor = app.read();
  assert.equal(floor.orders[orderId].phase, 'running');
  app.next('handoff', {orderId, recipient: '保管', location: '暗室', receipt: 'C-2', pieces: 2});
  floor = app.read();
  assert.equal(floor.orders[orderId].phase, 'running');
  assert.equal(transfers(floor).items[0].signed, 3);
  assert.equal(transfers(floor).items[0].outstanding, 0);
});

test('已有合格样机不得整单撤单，只能撤销未开工的补做预留', t => {
  const app = state(t);
  const orderId = partial(app, {pieces: 4}, 3);
  assert.throws(() => app.next('cancel', {orderId, reason: '方案取消'}), {code: 'phase_conflict'});
  app.next('plan', {orderId, stationId: 'M-02', lotId: 'B-22'});
  app.next('cancel', {orderId, reason: '暂停补做'});
  const floor = app.read();
  assert.equal(floor.orders[orderId].phase, 'partial');
  assert.equal(floor.orders[orderId].attempts.at(-1).status, 'canceled');
  assert.equal(floor.orders[orderId].attempts.at(-1).material.status, 'released');
  assert.equal(amounts(floor.lots['B-22']).reserved, 0);
  assert.equal(amounts(floor.lots['B-21']).consumed, 8);
  assert.equal(trace(floor, orderId).qualified, 3);
  assert.doesNotThrow(() => checkFloor(floor));
  app.next('handoff', {orderId, recipient: '保管', location: '暗室', receipt: 'D-1', pieces: 3});
  const delivered = app.read();
  assert.equal(delivered.orders[orderId].phase, 'partial');
});
