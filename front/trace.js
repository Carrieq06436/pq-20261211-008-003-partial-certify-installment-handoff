import {atRevision, orderPath} from './api.js';
import {button, facts, node, table, title} from './dom.js';

const outcomes = {
  reserved: '已备料', running: '试制中', checking: '待终检', failed: '试制失败',
  partial: '部分合格', rejected: '终检退回', accepted: '待交接', delivered: '已交接', canceled: '已撤单',
};
const materialStates = {held: '已预留', consumed: '已耗用', released: '已归还'};
const stationStates = {started: '开始试制', released: '释放工位', paused: '暂停', reopened: '恢复'};

function attempts(items) {
  return items.map(attempt => node('li', {class: 'subcard'},
    node('h3', {}, attempt.id), facts([
      ['工位', attempt.stationId], ['结果', outcomes[attempt.status]],
      ['试制件数', attempt.pieces], ['合格件数', attempt.qualified], ['退回件数', attempt.returned],
      ['已签收', attempt.signed], ['签收编号', attempt.receipts.join(' ')],
      ['材料批', attempt.material.lotId], ['料量', attempt.material.quantity],
      ['材料状态', materialStates[attempt.material.status]], ['操作员', attempt.operator],
      ['终检', attempt.inspection?.qualified != null
        ? `${attempt.inspection.qualified} / ${attempt.pieces} 合格`
        : '—'],
    ])));
}

function batches(items) {
  if (!items.length) return node('p', {class: 'empty'}, '尚无签收记录');
  return table('分批签收清单', ['签收编号', '本次实发', '接收人', '接收地点', '签收时间'],
    items.map(batch => [batch.receipt, batch.pieces, batch.recipient, batch.location, batch.at]));
}

function chronology(events) {
  return table('工单历史', ['时间', '事件', '试次', '说明'], events.map(event =>
    [event.at, event.label, event.attemptId ?? '—',
      event.note || event.reason || event.recipient || event.receipt || '—']));
}

export async function render({revision, latest, signal, order, refreshTrace}) {
  const base = orderPath(order) + '/trace';
  const report = await atRevision(base, revision, signal);
  const frozen = revision !== latest;
  return node('section', {class: 'card'},
    title(report.order.title + ' · 追溯', '当前查看版次 ' + report.revision),
    facts([
      ['工单', order], ['试次', report.attempts.length], ['实际耗料', report.consumption],
      ['总件数', report.order.pieces], ['已终检合格', report.qualified], ['已签收', report.signed],
      ['待签收', report.outstanding], ['当前欠件', report.shortfall],
    ]),
    node('div', {class: 'tools'},
      node('a', {class: 'download', href: base + '.csv?revision=' + report.revision}, '下载此版 CSV'),
      frozen && button('切换到最新版次', refreshTrace)),
    node('h3', {}, '试次记录'), node('ol', {class: 'records'}, attempts(report.attempts)),
    node('h3', {}, '签收记录'), batches(report.deliveries),
    chronology(report.events),
    report.stationEvents.length > 0 && table('相关工位事件', ['工位', '时间', '事件', '说明'],
      report.stationEvents.map(event => [
        event.stationId, event.at, stationStates[event.kind], event.reason || event.attemptId || '—',
      ])));
}
