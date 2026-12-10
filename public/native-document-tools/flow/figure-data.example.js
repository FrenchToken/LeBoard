// Synthetic example data for the flow figure: an order pipeline. Root supplies the real figure-data.js.
window.BOARD_FLOW_DATA = {
  lang: 'en',
  map: {
    label: 'An order travels from the shop to the warehouse',
    nodes: [
      { id: 'shop', title: 'Shop', lines: ['web app'], x: 20, y: 40, w: 130, h: 64, color: 'blue' },
      { id: 'api', title: 'Orders API', lines: ['POST /orders'], x: 220, y: 40, w: 150, h: 64, color: 'purple' },
      { id: 'db', title: 'Orders table', lines: ['primary store'], x: 220, y: 170, w: 150, h: 64, color: 'gray' },
      { id: 'queue', title: 'Queue', lines: ['order.created'], x: 440, y: 40, w: 140, h: 64, color: 'orange' },
      { id: 'picker', title: 'Picker', lines: ['worker'], x: 650, y: 40, w: 130, h: 64, color: 'green' },
      { id: 'stock', title: 'Stock table', lines: ['reservations'], x: 650, y: 170, w: 130, h: 64, color: 'gray' },
      { id: 'mail', title: 'Mailer', lines: ['confirmation'], x: 440, y: 170, w: 140, h: 64, color: 'teal' },
    ],
    edges: [
      { id: 'e-shop-api', d: 'M150 72 L216 72', lx: 183, ly: 62, label: 'order' },
      { id: 'e-api-db', d: 'M295 104 L295 166', lx: 330, ly: 140, label: 'insert' },
      { id: 'e-api-queue', d: 'M370 72 L436 72', lx: 403, ly: 62, label: 'publish' },
      { id: 'e-queue-picker', d: 'M580 72 L646 72', lx: 613, ly: 62, label: 'deliver' },
      { id: 'e-picker-stock', d: 'M715 104 L715 166', lx: 752, ly: 140, label: 'reserve' },
      { id: 'e-queue-mail', d: 'M510 104 L510 166', lx: 545, ly: 140, label: 'deliver' },
      { id: 'e-picker-queue', d: 'M650 92 C620 120 600 120 580 96', lx: 615, ly: 128, label: 'ack' },
      { id: 'e-api-shop', d: 'M216 92 C190 116 176 116 150 96', lx: 183, ly: 128, label: '201' },
    ],
  },
  steps: [
    {
      title: 'An order is placed', path: 'Shop → Orders API', text: 'The shop sends one order for two lamps.', ref: 'Example step 1',
      nodes: ['shop', 'api'], edges: [{ id: 'e-shop-api', label: 'order', token: 'o-17' }],
      state: [
        { store: 'Orders table', name: 'orders', cols: ['id', 'item', 'qty', 'status'], rows: [], empty: 'No orders yet.' },
        { store: 'Queue', name: 'order.created', cols: ['message'], rows: [], empty: 'Empty.' },
      ],
    },
    {
      title: 'The API stores it', path: 'Orders API → Orders table', text: 'The order is written **before** anything else happens: `status` starts as `new`. A [link](https://example.com) stays literal.', ref: 'Example step 2 · `orders.insert`',
      nodes: ['api', 'db'], edges: [{ id: 'e-api-db', label: 'insert', token: 'o-17' }],
      state: [
        { store: 'Orders table', name: 'orders', cols: ['id', 'item', 'qty', 'status'], rows: [['o-17', 'lamp', 2, 'new']], changed: [0] },
        { store: 'Queue', name: 'order.created', cols: ['message'], rows: [], empty: 'Empty.' },
      ],
    },
    {
      title: 'An event is published', path: 'Orders API → Queue', text: 'One message announces the new order; the shop gets its answer.', ref: 'Example step 3',
      nodes: ['api', 'queue', 'shop'], edges: [{ id: 'e-api-queue', label: 'publish', token: 'o-17' }, { id: 'e-api-shop', label: '201' }],
      state: [
        { store: 'Orders table', name: 'orders', cols: ['id', 'item', 'qty', 'status'], rows: [['o-17', 'lamp', 2, 'new']] },
        { store: 'Queue', name: 'order.created', cols: ['message'], rows: [['o-17']], changed: [0] },
      ],
    },
    {
      title: 'Two workers react', path: 'Queue → Picker, Mailer', text: 'Each subscriber gets its own copy of the message.', ref: 'Example step 4',
      nodes: ['queue', 'picker', 'mail'], edges: [{ id: 'e-queue-picker', token: 'o-17' }, { id: 'e-queue-mail', token: 'o-17' }],
      stateTitle: 'After delivery',
      state: [
        {
          store: 'Stock table', name: 'reservations', cols: ['record_key', 'state', 'owner_id', 'revision', 'lease_expires_at', 'result'],
          rows: [
            ['res:o-17:lamp', 'held', 'picker-2', 3, '2026-01-01T10:05:00Z', 'reserved 2 of 2 in aisle B; label printed'],
            ['res:o-12:desk', 'released', 'picker-1', 7, '—', 'ok'],
          ],
          changed: [0],
        },
        { store: 'Queue', name: 'order.created', cols: ['message', 'acked by'], rows: [['o-17', '—']] },
      ],
    },
    {
      title: 'The picker is down', path: 'Queue ⇢ Picker', text: 'A synthetic failure: the message waits; nothing is lost.', ref: 'Example step 5',
      nodes: ['queue'], down: ['picker'], edges: [],
      state: [
        { store: 'Queue', name: 'order.created', cols: ['message', 'acked by'], rows: [['o-17', 'mailer']], changed: [[0, 1]] },
      ],
    },
  ],
};
