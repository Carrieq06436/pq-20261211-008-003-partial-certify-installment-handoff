import {notice, requireRule, text, whole} from './rules.js';
import {
  batchesOf, piecesOf, position, qualifiedOf, receiptsFor, returnedOf, signedOf, syncStatuses,
} from './progress.js';

export function certify(order, attempt, input, method, at) {
  const inspector = text(input.inspector, '检验员', 40);
  const criteria = input.criteria;
  requireRule(criteria && !Array.isArray(criteria) && typeof criteria === 'object',
    'invalid_input', '请填写终检结果');
  requireRule(Object.keys(criteria).length === method.checks.length &&
    method.checks.every(key => Object.hasOwn(criteria, key) && typeof criteria[key] === 'boolean'),
    'invalid_input', '终检项目不齐全或格式无效');
  const total = piecesOf(order, attempt);
  let qualified;
  let returned;
  if (input.qualified === undefined && input.returned === undefined) {
    qualified = method.checks.every(key => criteria[key]) ? total : 0;
    returned = total - qualified;
  } else {
    if (input.qualified === undefined) {
      returned = whole(input.returned, '退回件数', 0, total);
      qualified = total - returned;
    } else if (input.returned === undefined) {
      qualified = whole(input.qualified, '合格件数', 0, total);
      returned = total - qualified;
    } else {
      qualified = whole(input.qualified, '合格件数', 0, total);
      returned = whole(input.returned, '退回件数', 0, total);
    }
  }
  requireRule(qualified + returned === total, 'invalid_input',
    '合格件数与退回件数之和须等于本次试制件数', 422, {pieces: total});
  requireRule(qualified > 0 || returned > 0, 'invalid_input', '请核定本次合格与退回件数');
  requireRule(method.checks.every(key => criteria[key]) || qualified < total,
    'invalid_input', '存在不合格检验项时须退回至少一件样机');
  const note = returned > 0 || input.note ? text(input.note, '检验说明', 200) : '';
  attempt.inspection = {
    at,
    inspector,
    checks: method.checks.map(label => ({label, passed: criteria[label]})),
    passed: qualified === total,
    qualified,
    returned,
    note,
  };
  syncStatuses(order);
  notice(order, qualified === total ? 'accepted' : qualified > 0 ? 'split' : 'rejected', at,
    {attemptId: attempt.id, inspector, qualified, returned, note});
}

export function dispatch(order, input, at) {
  const state = position(order);
  requireRule(state.outstanding > 0, 'handoff_blocked', '当前没有待签收的合格样机', 409);
  const recipient = text(input.recipient, '接收人', 40);
  const location = text(input.location, '接收地点', 60);
  const receipt = text(input.receipt, '签收编号', 40);
  const pieces = input.pieces === undefined
    ? state.outstanding
    : whole(input.pieces, '本次实发件数', 1, order.pieces);
  requireRule(pieces <= state.outstanding, 'handoff_blocked', '实发件数超过待签收的合格样机',
    409, {outstanding: state.outstanding});
  order.deliveries ??= batchesOf(order);
  const used = order.deliveries.some(batch => batch.receipt === receipt);
  requireRule(!used, 'receipt_used', '签收编号已用于另一笔交接', 409);
  const allocations = [];
  let left = pieces;
  for (const attempt of order.attempts) {
    if (left === 0) break;
    const free = qualifiedOf(order, attempt) - signedOf(order, attempt);
    if (free <= 0) continue;
    const take = Math.min(free, left);
    allocations.push({attemptId: attempt.id, pieces: take});
    left -= take;
  }
  order.deliveries.push({at, recipient, location, receipt, pieces, allocations});
  for (const attempt of order.attempts) {
    const signed = signedOf(order, attempt);
    if (signed > 0 && signed === qualifiedOf(order, attempt)) {
      attempt.handoff = {at, recipient, location, receipt, pieces: signed};
    }
  }
  syncStatuses(order);
  notice(order, 'delivered', at, {
    receipt, recipient, location, pieces, attempts: allocations.map(item => item.attemptId),
  });
}

export function dispatches(state) {
  return Object.values(state.orders).flatMap(order => {
    const progress = position(order);
    const batches = batchesOf(order);
    const attempts = order.attempts.filter(attempt => qualifiedOf(order, attempt) > 0);
    if (!batches.length && !attempts.length) return [];
    return [{
      id: order.id,
      title: order.title,
      pieces: order.pieces,
      attemptId: attempts.at(-1)?.id ?? null,
      qualified: progress.qualified,
      signed: progress.signed,
      outstanding: progress.outstanding,
      shortfall: progress.shortfall,
      attempts: attempts.map(attempt => ({
        id: attempt.id,
        pieces: piecesOf(order, attempt),
        qualified: qualifiedOf(order, attempt),
        returned: returnedOf(order, attempt),
        signed: signedOf(order, attempt),
        inspector: attempt.inspection?.inspector ?? null,
        acceptedAt: attempt.inspection?.at ?? null,
        receipts: receiptsFor(order, attempt),
      })),
      batches,
      handoff: batches.at(-1) ?? null,
    }];
  });
}
