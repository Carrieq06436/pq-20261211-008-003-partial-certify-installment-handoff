import {methods} from './catalog.js';
import {reserve, settle} from './inventory.js';
import {assignment, begin, finish, setStation} from './stations.js';
import {certify, dispatch} from './custody.js';
import {actionsFor, batchesOf, inFlight, planPieces, position, syncStatuses} from './progress.js';
import {entry, notice, requireRule, text, whole} from './rules.js';

function create(state, input, at) {
  const title = text(input.title, '样机名称', 60);
  const team = text(input.team, '小组', 40);
  const pieces = whole(input.pieces, '样机件数', 1, 8);
  const method = entry(methods, input.method, '试制工艺');
  const id = 'S-' + String(state.nextOrder++).padStart(3, '0');
  const order = {
    id, title, team, pieces, method: method.id,
    phase: 'draft', attempts: [], deliveries: [], history: [],
  };
  state.orders[id] = order;
  notice(order, 'submitted', at, {team});
  return {orderId: id};
}

function allow(order, phases) {
  requireRule(phases.includes(order.phase), 'phase_conflict', '该工单状态下不能办理这项操作',
    409, {phase: order.phase});
}

function plan(state, order, input, at) {
  allow(order, ['draft', 'failed', 'partial', 'accepted']);
  requireRule(!inFlight(order), 'phase_conflict', '该工单尚有在途试次，不能另开补做', 409);
  const pieces = planPieces(order);
  requireRule(pieces > 0, 'phase_conflict', '该工单已无欠件，无需补做', 409);
  const method = methods[order.method];
  const station = assignment(state, input.stationId, method, pieces);
  const id = order.id + '/' + (order.attempts.length + 1);
  const material = reserve(state, id, method, input.lotId, pieces);
  order.attempts.push({id, pieces, stationId: station.id, material, status: 'reserved', reservedAt: at});
  order.phase = 'reserved';
  notice(order, 'reserved', at, {
    attemptId: id, stationId: station.id, lotId: material.lotId, pieces,
  });
}

function start(state, order, input, at) {
  allow(order, ['reserved']);
  const current = order.attempts.at(-1);
  const station = assignment(state, current.stationId, methods[order.method], current.pieces, true);
  const operator = text(input.operator, '操作员', 40);
  settle(state, current.id, current.material, 'consumed');
  begin(station, current.id, at);
  current.operator = operator;
  current.startedAt = at;
  current.status = 'running';
  order.phase = 'running';
  notice(order, 'started', at, {attemptId: current.id, operator});
}

function conclude(state, order, input, at) {
  allow(order, ['running']);
  const current = order.attempts.at(-1);
  requireRule(['made', 'failed'].includes(input.outcome), 'invalid_input', '请选择试制结果');
  const failed = input.outcome === 'failed';
  const note = failed || input.note ? text(input.note, '试制说明', 200) : '';
  finish(state, current.stationId, current.id, at);
  current.closedAt = at;
  current.outcome = {value: input.outcome, note};
  current.status = failed ? 'failed' : 'checking';
  order.phase = current.status;
  notice(order, input.outcome, at, {attemptId: current.id, note});
}

function cancel(state, order, input, at) {
  allow(order, ['draft', 'reserved', 'failed', 'partial', 'accepted']);
  const reason = text(input.reason, '撤单原因', 120);
  const current = order.attempts.at(-1);
  const progress = position(order);
  if (current?.status === 'reserved') {
    settle(state, current.id, current.material, 'released');
    current.status = 'canceled';
    current.closedAt = at;
    if (progress.qualified > 0 || progress.signed > 0) {
      notice(order, 'reservation_canceled', at,
        {attemptId: current.id, reason, pieces: current.pieces});
      syncStatuses(order);
      return;
    }
  }
  requireRule(progress.qualified === 0 && progress.signed === 0,
    'cancel_blocked', '该工单已有合格样机或签收记录，不能整单撤单', 409);
  order.phase = 'canceled';
  notice(order, 'canceled', at, {reason});
}

function inspect(state, order, input, at) {
  allow(order, ['checking']);
  certify(order, order.attempts.at(-1), input, methods[order.method], at);
}

function handoff(state, order, input, at) {
  const receipt = typeof input.receipt === 'string' ? input.receipt.trim() : '';
  const used = Object.values(state.orders).some(candidate =>
    batchesOf(candidate).some(batch => batch.receipt === receipt));
  requireRule(!used, 'receipt_used', '签收编号已用于另一笔交接', 409);
  dispatch(order, input, at);
}

const transitions = {plan, start, conclude, inspect, handoff, cancel};

export function apply(state, action, input, at) {
  if (action === 'create') return create(state, input, at);
  if (action === 'station') return setStation(state, input, at);
  requireRule(Object.hasOwn(transitions, action), 'unknown_action', '此操作不存在', 404);
  const order = entry(state.orders, input.orderId, '工单');
  requireRule(actionsFor(order).includes(action), 'phase_conflict', '该工单状态下不能办理这项操作',
    409, {phase: order.phase});
  transitions[action](state, order, input, at);
  syncStatuses(order);
  return {orderId: order.id};
}
