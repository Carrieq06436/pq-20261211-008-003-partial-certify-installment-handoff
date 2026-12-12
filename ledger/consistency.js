import {methods} from '../workshop/catalog.js';
import {
  batchesOf, piecesOf, position, qualifiedOf, returnedOf, signedOf,
} from '../workshop/progress.js';

const phaseStates = {
  draft: [null],
  reserved: ['reserved'],
  running: ['running'],
  failed: ['failed', 'rejected', 'canceled'],
  partial: ['partial', 'failed', 'rejected', 'canceled', 'delivered', 'accepted'],
  checking: ['checking'],
  accepted: ['accepted', 'delivered', 'partial'],
  delivered: ['delivered'],
  canceled: [null, 'canceled', 'failed', 'rejected'],
};
const stockStates = {
  reserved: 'held',
  running: 'consumed',
  failed: 'consumed',
  partial: 'consumed',
  checking: 'consumed',
  rejected: 'consumed',
  accepted: 'consumed',
  delivered: 'consumed',
  canceled: 'released',
};
const openStates = new Set(['reserved', 'running', 'checking']);

function check(condition, detail) {
  if (!condition) throw new Error('工单台账一致性错误 ' + detail);
}

function attemptIndex(floor) {
  const active = new Map();
  const hold = new Map();
  const consumed = new Map();
  for (const [id, order] of Object.entries(floor.orders)) {
    const method = methods[order.method];
    check(order.id === id && method && Number.isInteger(order.pieces), id);
    const last = order.attempts.at(-1);
    check(phaseStates[order.phase]?.includes(last?.status ?? null), id + ' 工单阶段');
    const progress = position(order);
    check(progress.qualified <= order.pieces, id + ' 合格件数');
    check(progress.signed <= progress.qualified, id + ' 签收件数');
    order.attempts.forEach((attempt, index) => {
      const key = id + '/' + (index + 1);
      const {material, inspection} = attempt;
      const lot = floor.lots[material.lotId];
      const pieces = piecesOf(order, attempt);
      check(attempt.id === key, key + ' 尝试顺序');
      check(attempt === last || !openStates.has(attempt.status), key + ' 在途顺序');
      check(floor.stations[attempt.stationId]?.methods.includes(method.id), key + ' 工位');
      check(lot?.material === method.material && material.quantity === method.unitsPerPiece * pieces,
        key + ' 材料');
      check(stockStates[attempt.status] === material.status, key + ' 材料状态');
      if (attempt.status === 'running') {
        check(!active.has(attempt.stationId), key + ' 工位多占');
        active.set(attempt.stationId, key);
      }
      if (material.status === 'held') {
        const list = hold.get(lot.id) ?? new Map();
        list.set(key, material.quantity);
        hold.set(lot.id, list);
      } else if (material.status === 'consumed') {
        consumed.set(lot.id, (consumed.get(lot.id) ?? 0) + material.quantity);
      }
      if (inspection) {
        check(qualifiedOf(order, attempt) + returnedOf(order, attempt) === pieces, key + ' 分件终检');
        check(inspection.passed === (qualifiedOf(order, attempt) === pieces), key + ' 缺合格终检');
        if (attempt.status === 'accepted' || attempt.status === 'delivered') {
          check(qualifiedOf(order, attempt) === pieces, key + ' 缺全数合格终检');
        }
        if (attempt.status === 'rejected') check(qualifiedOf(order, attempt) === 0, key + ' 缺全数退回终检');
        if (attempt.status === 'partial') check(qualifiedOf(order, attempt) > 0, key + ' 缺部分合格终检');
      } else {
        check(!['partial', 'accepted', 'delivered', 'rejected'].includes(attempt.status),
          key + ' 缺终检记录');
      }
      if (attempt.status === 'delivered') {
        check(signedOf(order, attempt) === qualifiedOf(order, attempt) && qualifiedOf(order, attempt) > 0,
          key + ' 签收冲突');
      }
      if (attempt.handoff) {
        check(signedOf(order, attempt) === qualifiedOf(order, attempt) && qualifiedOf(order, attempt) > 0,
          key + ' 提前交接');
        check(attempt.handoff.pieces === qualifiedOf(order, attempt), key + ' 签收冲突');
      }
    });
    const receipts = new Set();
    let signed = 0;
    for (const batch of batchesOf(order)) {
      check(!receipts.has(batch.receipt), id + ' 签收编号重复');
      receipts.add(batch.receipt);
      check(batch.allocations.reduce((sum, item) => sum + item.pieces, 0) === batch.pieces,
        id + ' 签收分摊');
      signed += batch.pieces;
      for (const item of batch.allocations) {
        check(order.attempts.some(attempt => attempt.id === item.attemptId), id + ' 签收试次');
      }
    }
    check(signed === progress.signed, id + ' 签收件数汇总');
    check(progress.outstanding === 0 || order.phase !== 'delivered', id + ' 交接余件');
  }
  return {hold, consumed, active};
}

export function checkFloor(floor) {
  const {hold, consumed, active} = attemptIndex(floor);
  for (const [id, station] of Object.entries(floor.stations)) {
    check(station.id === id && station.active === (active.get(id) ?? null), id + ' 占用不一致');
  }
  for (const [id, lot] of Object.entries(floor.lots)) {
    const holds = hold.get(id) ?? new Map();
    const balance = Object.entries(lot.reserved);
    check(lot.id === id && balance.length === holds.size, id + ' 预留条目');
    check(balance.every(([key, quantity]) => holds.get(key) === quantity), id + ' 预留数量');
    check(lot.consumed === (consumed.get(id) ?? 0), id + ' 实际耗用');
    const sum = balance.reduce((total, [, quantity]) => total + quantity, lot.consumed);
    check(Number.isSafeInteger(lot.received) && sum <= lot.received, id + ' 实物不足');
  }
}
