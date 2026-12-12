import {atRevision} from './api.js';
import {facts, field, form, input, node, title} from './dom.js';

function batchList(item) {
  if (!item.batches.length) return null;
  return node('ul', {class: 'records'}, item.batches.map(batch => node('li', {class: 'subcard'},
    facts([
      ['签收编号', batch.receipt],
      ['本次实发', batch.pieces],
      ['接收人', batch.recipient],
      ['接收地点', batch.location],
      ['签收时间', batch.at],
    ]))));
}

function handoffCard(item, send) {
  const canSign = item.outstanding > 0;
  return node('article', {class: 'subcard'},
    node('h3', {}, item.title), facts([
      ['工单', item.id],
      ['总件数', item.pieces],
      ['已终检合格', item.qualified],
      ['已签收', item.signed],
      ['待签收', item.outstanding],
      ['当前欠件', item.shortfall],
    ]),
    node('ul', {class: 'records'}, item.attempts.map(attempt => node('li', {},
      facts([
        ['合格试次', attempt.id],
        ['试制件数', attempt.pieces],
        ['合格件数', attempt.qualified],
        ['退回件数', attempt.returned],
        ['已签收', attempt.signed],
        ['检验员', attempt.inspector],
        ['签收编号', attempt.receipts.join(' ')],
      ])))),
    batchList(item),
    canSign ? form('确认本次签收', values => send('handoff', {
      orderId: item.id, ...values, pieces: Number(values.pieces),
    }), [
      field('接收人', input('recipient', {maxlength: 40})),
      field('接收地点', input('location', {maxlength: 60})),
      field('签收编号', input('receipt', {maxlength: 40})),
      field(`本次实发件数（待签 ${item.outstanding} 件）`,
        input('pieces', {type: 'number', min: 1, max: item.outstanding, value: item.outstanding})),
    ]) : node('p', {class: 'muted'}, '该工单当前没有待签收的合格样机。'));
}

export async function render({revision, signal, send, order}) {
  const {items} = await atRevision('/api/transfers', revision, signal);
  const ordered = items.toSorted((a, b) => Number(b.id === order) - Number(a.id === order));
  return node('section', {class: 'card'},
    title('样机交接', `版次 ${revision} · 合格样机可分一次或多次签收。`),
    ordered.length ? ordered.map(item => handoffCard(item, send))
      : node('p', {class: 'empty'}, '暂无通过终检的样机'));
}
