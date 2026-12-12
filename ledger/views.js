import {methods, phases} from '../workshop/catalog.js';
import {choices, inventory} from '../workshop/inventory.js';
import {assess, candidates} from '../workshop/stations.js';
import {dispatches} from '../workshop/custody.js';
import {
  actionsFor, batchesOf, inFlight, inspectionStatus, piecesOf, planPieces, position,
  qualifiedOf, receiptsFor, returnedOf, signedOf,
} from '../workshop/progress.js';
import {entry} from '../workshop/rules.js';

function summary(order) {
  const progress = position(order);
  return {
    id: order.id,
    title: order.title,
    team: order.team,
    pieces: order.pieces,
    phase: order.phase,
    status: phases[order.phase],
    stationId: order.attempts.at(-1)?.stationId ?? null,
    attempts: order.attempts.length,
    qualified: progress.qualified,
    signed: progress.signed,
    outstanding: progress.outstanding,
    shortfall: progress.shortfall,
    receipts: batchesOf(order).map(batch => batch.receipt),
  };
}

export function board(state) {
  const orders = Object.values(state.orders).reverse();
  const counts = Object.fromEntries(Object.keys(phases).map(phase => [phase, 0]));
  for (const order of orders) counts[order.phase]++;
  return {
    revision: state.revision,
    methods: Object.values(methods).map(({id, title}) => ({id, title})),
    phases: Object.entries(phases).map(([id, name]) => ({id, name})),
    counts,
    orders: orders.map(summary),
    stations: Object.values(state.stations).map(({id, title, active, enabled}) => ({id, title, active, enabled})),
  };
}

export function detail(state, orderId) {
  const order = entry(state.orders, orderId, '工单');
  const method = methods[order.method];
  const attempt = order.attempts.at(-1) ?? null;
  const actions = actionsFor(order);
  const canPlan = actions.includes('plan');
  const pieces = planPieces(order);
  const start = order.phase === 'reserved'
    ? assess(state.stations[attempt.stationId], method, attempt.pieces, true)
    : null;
  const progress = position(order);
  return {
    revision: state.revision,
    ...summary(order),
    method: method.title,
    actions,
    start,
    checks: method.checks,
    attempt,
    attempts: order.attempts.map(item => ({
      id: item.id,
      stationId: item.stationId,
      status: item.status,
      statusText: phases[item.status],
      pieces: piecesOf(order, item),
      qualified: qualifiedOf(order, item),
      returned: returnedOf(order, item),
      signed: signedOf(order, item),
      receipts: receiptsFor(order, item),
    })),
    deliveries: batchesOf(order).map(batch => ({
      receipt: batch.receipt, pieces: batch.pieces, recipient: batch.recipient, at: batch.at,
    })),
    attemptPieces: attempt ? piecesOf(order, attempt) : pieces,
    planPieces: pieces,
    qualified: progress.qualified,
    signed: progress.signed,
    outstanding: progress.outstanding,
    shortfall: progress.shortfall,
    stationOptions: canPlan ? candidates(state, method, pieces) : [],
    lotOptions: canPlan ? choices(state, method, pieces) : [],
  };
}

const eventLabels = {
  submitted: '提交',
  reserved: '材料预留',
  started: '开工扣料',
  made: '试制结束',
  failed: '试制失败',
  accepted: '终检全数合格',
  split: '终检部分合格',
  rejected: '终检全数退回',
  delivered: '分批签收',
  reservation_canceled: '撤销补做预留',
  canceled: '撤单',
};

export function trace(state, orderId) {
  const order = entry(state.orders, orderId, '工单');
  const related = new Set(order.attempts.map(attempt => attempt.id));
  const stationEvents = Object.values(state.stations).flatMap(station =>
    station.history.filter(event => related.has(event.attemptId) || related.has(event.active))
      .map(event => ({stationId: station.id, ...event})));
  const progress = position(order);
  return {
    revision: state.revision,
    order: summary(order),
    attempts: order.attempts.map(attempt => ({
      ...attempt,
      pieces: piecesOf(order, attempt),
      qualified: qualifiedOf(order, attempt),
      returned: returnedOf(order, attempt),
      signed: signedOf(order, attempt),
      receipts: receiptsFor(order, attempt),
      outcomeLabel: inspectionStatus(order, attempt),
    })),
    deliveries: batchesOf(order),
    qualified: progress.qualified,
    signed: progress.signed,
    outstanding: progress.outstanding,
    shortfall: progress.shortfall,
    inFlight: inFlight(order),
    events: order.history.map(event => ({...event, label: eventLabels[event.kind]})),
    stationEvents: stationEvents.sort((a, b) => a.at.localeCompare(b.at)),
    consumption: order.attempts.reduce((sum, attempt) =>
      sum + (attempt.material.status === 'consumed' ? attempt.material.quantity : 0), 0),
  };
}

export function stock(state) {
  return {revision: state.revision, lots: inventory(state)};
}

export function transfers(state) {
  return {revision: state.revision, items: dispatches(state)};
}

function csvCell(value) {
  let cell = String(value ?? '');
  if (/^[=+\-@\t\r\n]/u.test(cell)) cell = "'" + cell;
  return '"' + cell.replaceAll('"', '""') + '"';
}

export function traceCsv(report) {
  const header = [
    '版次', '工单', '样机', '尝试', '工位', '材料批', '数量', '材料状态', '结果', '检验员', '签收编号',
    '总件数', '试制件数', '合格件数', '退回件数', '已签收件数', '当前欠件',
  ];
  const rows = report.attempts.map(attempt => [
    report.revision, report.order.id, report.order.title, attempt.id, attempt.stationId,
    attempt.material.lotId, attempt.material.quantity, attempt.material.status,
    attempt.status, attempt.inspection?.inspector, attempt.receipts.join(' '),
    report.order.pieces, attempt.pieces, attempt.qualified, attempt.returned, attempt.signed,
    report.shortfall,
  ]);
  for (const batch of report.deliveries) {
    rows.push([
      report.revision, report.order.id, report.order.title, '', '', '', '', '', 'handoff',
      batch.recipient, batch.receipt, report.order.pieces, '', '', '', batch.pieces, report.shortfall,
    ]);
  }
  return [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
