import {button, facts, field, form, input, node, select, table, title} from './dom.js';

function creation(data, send) {
  return node('details', {class: 'create-card', open: !data.orders.length},
    node('summary', {}, '新建试制单'),
    form('提交工单', values => send('create', {...values, pieces: Number(values.pieces)}), [
      field('样机名称', input('title', {maxlength: 60})),
      field('小组', input('team', {maxlength: 40})),
      field('试制工艺', select('method', data.methods)),
      field('样机件数', input('pieces', {type: 'number', min: 1, max: 8, value: 2})),
    ]));
}

function orderList(data, active, filter, open) {
  const orders = data.orders.filter(order => filter === 'all' || order.phase === filter);
  if (!orders.length) return node('p', {class: 'empty'}, '暂无这一状态的工单');
  return node('ul', {class: 'orders'}, orders.map(order =>
    node('li', {}, button('', () => open(order.id), {
      class: 'order',
      'aria-pressed': order.id === active ? 'true' : 'false',
    }))).map((row, index) => {
    const order = orders[index];
    row.firstChild.append(node('span', {}, node('strong', {}, order.title),
      node('small', {}, `${order.id} · ${order.team} · ${order.pieces} 件 · 合格 ${order.qualified} · 已签 ${order.signed}`)),
    node('span', {class: 'phase ' + order.phase}, order.status));
    return row;
  }));
}

export function bench(data, selection, handlers) {
  const filter = select('filter', [{id: 'all', name: '全部状态'}, ...data.phases
    .map(({id, name}) => ({id, name: name + ' · ' + data.counts[id]}))], selection.filter);
  filter.addEventListener('change', () => handlers.filter(filter.value));
  const list = node('div', {});
  const renderList = (active, phase) => list.replaceChildren(orderList(data, active, phase, handlers.open));
  renderList(selection.order, selection.filter);
  return {
    mount: node('section', {class: 'bench'},
      title('试制工单', '按工单备料、开工和终检，合格样机可分次签收。'),
      creation(data, handlers.send), field('工单状态', filter), list),
    updateSelection(active, phase) {
      renderList(active, phase);
    },
  };
}

function plan(detail, send) {
  const stations = detail.stationOptions.map(item => ({
    ...item,
    title: `${item.title} · ${item.ok ? item.active ? '可排程，当前忙' : item.id : item.reason}`,
  }));
  const lots = detail.lotOptions.map(item => ({
    ...item, name: `${item.name} · 可用 ${item.available} / 所需 ${item.quantity}`,
  }));
  return form(`确认补做备料（欠件 ${detail.planPieces} 件）`, values => send('plan', values), [
    field('工位', select('stationId', stations)),
    field('材料批', select('lotId', lots)),
  ], !stations.some(item => item.ok) || !lots.some(item => item.ok));
}

function start(detail, send) {
  return node('div', {},
    !detail.start.ok && node('p', {class: 'warning'}, detail.start.reason),
    form('开始试制', values => send('start', values), [
      field('操作员', input('operator', {maxlength: 40})),
    ], !detail.start.ok));
}

function conclude(send) {
  return form('记录试制结果', values => send('conclude', values), [
    field('试制结果', select('outcome', [
      {id: 'made', name: '完工待终检'},
      {id: 'failed', name: '试制失败'},
    ])),
    field('试制说明', input('note', {maxlength: 200, required: false})),
  ]);
}

function inspect(detail, send) {
  const total = detail.attemptPieces;
  return form('提交终检', ({inspector, note, ...values}) => {
    const qualified = Number(values.qualified);
    return send('inspect', {
      inspector,
      note,
      qualified,
      returned: total - qualified,
      criteria: Object.fromEntries(Object.entries(values)
        .filter(([key]) => key !== 'qualified')
        .map(([key, value]) => [key, value === 'yes'])),
    });
  }, [
    field('检验员', input('inspector', {maxlength: 40})),
    ...detail.checks.map(check => field(check, select(check, [
      {id: 'yes', name: '合格'}, {id: 'no', name: '不合格'},
    ]))),
    field(`本次合格件数（共 ${total} 件）`, input('qualified', {
      type: 'number', min: 0, max: total, value: total,
    })),
    field('检验说明（有退回件时必填）', input('note', {maxlength: 200, required: false})),
  ]);
}

function attemptSummary(attempt) {
  return facts([
    ['最近试次', attempt.id],
    ['试制件数', attempt.pieces],
    ['工位', attempt.stationId],
    ['材料批', attempt.material.lotId],
    ['用料量', attempt.material.quantity],
    ['试制说明', attempt.outcome?.note],
    ['检验说明', attempt.inspection?.note],
  ]);
}

function attemptTable(detail) {
  if (!detail.attempts.length) return null;
  return table('各试次分件记录', ['试次', '状态', '试制件数', '合格件数', '退回件数', '已签收', '签收单号'],
    detail.attempts.map(item => [
      item.id, item.statusText, item.pieces, item.qualified, item.returned, item.signed,
      item.receipts.join(' '),
    ]));
}

export function workOrder(detail, send, openTrace, openTransfers) {
  const {id, title: name, status, actions, attempt} = detail;
  const submit = (action, values) => send(action, {orderId: id, ...values});
  const phasePanel = [
    actions.includes('plan') && plan(detail, submit),
    actions.includes('start') && start(detail, submit),
    actions.includes('conclude') && conclude(submit),
    actions.includes('inspect') && inspect(detail, submit),
    actions.includes('handoff') && button('办理分批签收', openTransfers, {class: 'primary'}),
  ];
  const recent = attempt && attemptSummary(attempt);
  const progress = facts([
    ['总件数', detail.pieces],
    ['已终检合格', detail.qualified],
    ['已签收', detail.signed],
    ['待签收', detail.outstanding],
    ['当前欠件', detail.shortfall],
  ]);
  const receipts = detail.deliveries.length
    ? facts([['已签收单号', detail.deliveries.map(batch => `${batch.receipt}（${batch.pieces} 件）`).join('、')]])
    : null;
  const cancellation = actions.includes('cancel') && node('details', {},
    node('summary', {}, '撤单办理'),
    form('确认撤单', values => submit('cancel', values), [
      field('撤单原因', input('reason', {maxlength: 120})),
    ]));
  return node('article', {class: 'card'},
    title(name, `${id} · ${status}`), facts([
      ['小组', detail.team], ['工艺', detail.method], ['件数', detail.pieces],
    ]),
    progress, receipts, attemptTable(detail), recent, phasePanel, cancellation,
    button('查看该单追溯', () => openTrace(id)));
}
