export function piecesOf(order, attempt) {
  return Number.isSafeInteger(attempt.pieces) ? attempt.pieces : order.pieces;
}

export function qualifiedOf(order, attempt) {
  const inspection = attempt.inspection;
  if (!inspection) return 0;
  if (Number.isSafeInteger(inspection.qualified)) return inspection.qualified;
  return inspection.passed ? piecesOf(order, attempt) : 0;
}

export function returnedOf(order, attempt) {
  const inspection = attempt.inspection;
  if (!inspection) return 0;
  if (Number.isSafeInteger(inspection.returned)) return inspection.returned;
  return piecesOf(order, attempt) - qualifiedOf(order, attempt);
}

export function batchesOf(order) {
  if (Array.isArray(order.deliveries)) return order.deliveries;
  return order.attempts.filter(attempt => attempt.handoff).map(attempt => ({
    at: attempt.handoff.at,
    recipient: attempt.handoff.recipient,
    location: attempt.handoff.location,
    receipt: attempt.handoff.receipt,
    pieces: attempt.handoff.pieces,
    allocations: [{attemptId: attempt.id, pieces: attempt.handoff.pieces}],
  }));
}

export function signedOf(order, attempt) {
  return batchesOf(order).reduce((total, batch) => total + batch.allocations
    .filter(item => item.attemptId === attempt.id)
    .reduce((sum, item) => sum + item.pieces, 0), 0);
}

export function receiptsFor(order, attempt) {
  return batchesOf(order)
    .filter(batch => batch.allocations.some(item => item.attemptId === attempt.id))
    .map(batch => batch.receipt);
}

export function position(order) {
  let qualified = 0;
  let signed = 0;
  for (const attempt of order.attempts) {
    qualified += qualifiedOf(order, attempt);
    signed += signedOf(order, attempt);
  }
  return {
    total: order.pieces,
    qualified,
    signed,
    shortfall: Math.max(0, order.pieces - qualified),
    outstanding: Math.max(0, qualified - signed),
    complete: signed >= order.pieces && qualified >= order.pieces,
  };
}

export function inFlight(order) {
  return ['reserved', 'running', 'checking'].includes(order.attempts.at(-1)?.status);
}

export function phaseFor(order) {
  if (order.phase === 'canceled') return 'canceled';
  const last = order.attempts.at(-1);
  if (!last) return 'draft';
  if (['reserved', 'running', 'checking'].includes(last.status)) return last.status;
  const state = position(order);
  if (state.complete) return 'delivered';
  if (state.shortfall > 0) return state.qualified > 0 ? 'partial' : 'failed';
  if (state.outstanding > 0) return 'accepted';
  return 'delivered';
}

export function settle(order) {
  order.phase = phaseFor(order);
  return order.phase;
}

export function actionsFor(order) {
  if (order.phase === 'canceled') return [];
  const state = position(order);
  const last = order.attempts.at(-1);
  const actions = [];
  if (!last) actions.push('plan', 'cancel');
  else if (last.status === 'reserved') actions.push('start', 'cancel');
  else if (last.status === 'running') actions.push('conclude');
  else if (last.status === 'checking') actions.push('inspect');
  else {
    if (state.shortfall > 0) actions.push('plan');
    if (state.qualified === 0 && state.signed === 0) actions.push('cancel');
  }
  if (state.outstanding > 0) actions.push('handoff');
  return actions;
}
export function planPieces(order) {
  return order.attempts.length ? position(order).shortfall : order.pieces;
}

export function inspectionStatus(order, attempt) {
  const qualified = qualifiedOf(order, attempt);
  const target = piecesOf(order, attempt);
  if (qualified <= 0) return 'rejected';
  return qualified < target ? 'partial' : 'accepted';
}

export function syncStatuses(order) {
  for (const attempt of order.attempts) {
    if (!attempt.inspection || attempt.status === 'canceled') continue;
    const qualified = qualifiedOf(order, attempt);
    const target = piecesOf(order, attempt);
    if (qualified <= 0) attempt.status = 'rejected';
    else if (qualified < target) attempt.status = 'partial';
    else attempt.status = signedOf(order, attempt) >= qualified ? 'delivered' : 'accepted';
  }
  settle(order);
}
