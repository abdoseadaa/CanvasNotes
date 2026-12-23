// Every kind of chart, in the groups the picker shows. No DOM and no imports.
//
// A type says what it needs, and the rest of the chart code works from that:
//   fam    how the numbers are worked out (chart-data.js): 'cat' labels × series,
//          'parts' slices of a whole, 'xy' points, 'dist' all values of a column,
//          'num' one number, 'span' start and end dates
//   x      what the label column is: 'label' (default), 'num', 'date', 'split'
//          (optional groups) or null for none; `xName` is its name in the settings
//   roles  named value columns, in order, instead of a free choice; the last `opt` may be empty
//   one    a single value column;  group  can be split by a column (`groupName`)
//   agg    false when rows with the same label are never joined
//   needX  the label column can't be left out
//   mono   one color in shades, with room for more than eight parts
//   lines  drawn with lines or points, so patterns don't apply
//   goal   a goal number can be set;  sort  can be sorted by value;  bins, tension... as named
// `sample` names the numbers in SAMPLES that show the type at its best.

export const CHART_CATS = [
  { key: 'compare', label: 'Compare', icon: 'chart-column', hint: 'Which is bigger' },
  { key: 'time', label: 'Over time', icon: 'chart-line', hint: 'How it changed' },
  { key: 'parts', label: 'Parts of a whole', icon: 'chart-pie', hint: 'What it is made of' },
  { key: 'spread', label: 'Links and spread', icon: 'chart-scatter', hint: 'How values relate and where they fall' },
  { key: 'flow', label: 'Steps and plans', icon: 'chart-gantt', hint: 'What happens from start to end' },
  { key: 'single', label: 'Single numbers', icon: 'gauge', hint: 'One figure at a glance' },
];

const T = (cat, key, label, icon, desc, sample, o = {}) => ({ key, label, icon, cat, desc, sample, fam: 'cat', x: 'label', ...o });
const free = { group: true };
const bars = { ...free, sort: true, goal: true };

export const CHART_TYPES = [
  // Compare
  T('compare', 'bar', 'Columns', 'chart-column', 'Upright bars, side by side', 'cats', bars),
  T('compare', 'hbar', 'Bars', 'chart-bar', 'Sideways bars, good for long names', 'names', bars),
  T('compare', 'stacked', 'Stacked columns', 'chart-column-stacked', 'Totals and what they consist of', 'multi', bars),
  T('compare', 'hstacked', 'Stacked bars', 'chart-bar-stacked', 'Stacked, with room for long names', 'multi', bars),
  T('compare', 'full', '100% columns', 'chart-column-stacked', 'Shares of each column\'s total', 'multi', { ...free, full: true }),
  T('compare', 'hfull', '100% bars', 'chart-bar-stacked', 'Shares of each bar\'s total', 'multi', { ...free, full: true }),
  T('compare', 'lollipop', 'Lollipop', 'chart-no-axes-column', 'Light columns for many labels', 'names', { one: true, sort: true, goal: true }),
  T('compare', 'dot', 'Dot plot', 'chart-bar', 'Several values on one line each', 'multi', { ...free, sort: true, lines: true }),
  T('compare', 'dumbbell', 'Dumbbell', 'move-horizontal', 'The gap between two values', 'gap', { roles: ['From', 'To'], sort: true, lines: true, needX: true }),
  T('compare', 'range', 'Range bars', 'chart-bar', 'From the lowest to the highest', 'range', { roles: ['Lowest', 'Highest'], sort: true, needX: true }),
  T('compare', 'diverge', 'Plus and minus', 'chart-bar-increasing', 'Gains and losses around zero', 'change', { one: true, sort: true, needX: true }),
  T('compare', 'butterfly', 'Butterfly', 'chart-bar-stacked', 'Two sides, back to back', 'sides', { roles: ['Left side', 'Right side'], needX: true }),
  T('compare', 'bullet', 'Bar and target', 'goal', 'Each value against its target', 'target', { roles: ['Value', 'Target'], needX: true }),
  T('compare', 'radar', 'Radar', 'radar', 'A profile over several qualities', 'skills', { ...free, lines: true, needX: true }),
  T('compare', 'radial', 'Radial bars', 'loader-circle', 'Bars bent into rings', 'five', { one: true, sort: true, goal: true, needX: true }),
  T('compare', 'pareto', 'Pareto', 'chart-column-decreasing', 'Largest first, with the running share', 'names', { one: true, needX: true }),

  // Over time
  T('time', 'line', 'Line', 'chart-line', 'Change from point to point', 'months', { ...free, lines: true, goal: true }),
  T('time', 'smooth', 'Smooth line', 'chart-spline', 'The same, with soft curves', 'months', { ...free, lines: true, goal: true }),
  T('time', 'step', 'Step line', 'activity', 'Values that hold until they change', 'steps', { ...free, lines: true, goal: true }),
  T('time', 'area', 'Area', 'chart-area', 'Amounts building up', 'months', { ...free, goal: true }),
  T('time', 'fullarea', '100% area', 'chart-area', 'How shares shift', 'months', { ...free, full: true }),
  T('time', 'stream', 'Stream', 'waves', 'Many amounts swelling and shrinking', 'stream', free),
  T('time', 'band', 'Range band', 'chart-area', 'A low and a high, over time', 'temps', { roles: ['Lowest', 'Highest'] }),
  T('time', 'combo', 'Columns and line', 'chart-column-increasing', 'The last series as a line on top', 'plan', { goal: true }),
  T('time', 'slope', 'Slope', 'trending-up', 'Before and after', 'before', { ...free, lines: true }),
  T('time', 'bump', 'Ranking', 'arrow-up-down', 'Who leads at each point', 'rank', { ...free, lines: true }),
  T('time', 'spark', 'Small lines', 'chart-no-axes-gantt', 'A small chart for each series', 'stream', { ...free, lines: true }),
  T('time', 'calendar', 'Calendar', 'calendar-days', 'A square for each day', 'days', { x: 'date', xName: 'Date', one: true }),
  T('time', 'candle', 'Candlestick', 'chart-candlestick', 'Open, high, low and close', 'stock', { roles: ['Open', 'High', 'Low', 'Close'], needX: true }),

  // Parts of a whole
  T('parts', 'pie', 'Pie', 'chart-pie', 'A few slices of one total', 'parts', { fam: 'parts', one: true, sort: true }),
  T('parts', 'donut', 'Donut', 'circle-dot', 'A pie with the total inside', 'parts', { fam: 'parts', one: true, sort: true }),
  T('parts', 'half', 'Half donut', 'gauge', 'A donut that takes less height', 'parts', { fam: 'parts', one: true, sort: true }),
  T('parts', 'rose', 'Rose', 'flower', 'Equal slices, longer when bigger', 'parts', { fam: 'parts', one: true, sort: true }),
  T('parts', 'strip', 'One bar', 'minus', 'All parts in a single bar', 'parts', { fam: 'parts', one: true, sort: true }),
  T('parts', 'waffle', 'Waffle', 'grid-3x3', 'A hundred squares, one for each percent', 'parts', { fam: 'parts', one: true, sort: true }),
  T('parts', 'treemap', 'Treemap', 'layout-dashboard', 'Many parts as tiles', 'many', { fam: 'parts', one: true, mono: true }),
  T('parts', 'packed', 'Bubbles', 'circle', 'Many parts as circles', 'many', { fam: 'parts', one: true, mono: true }),

  // Links and spread
  T('spread', 'scatter', 'Scatter', 'chart-scatter', 'Two numbers for each point', 'points', { fam: 'xy', x: 'num', xName: 'Horizontal axis', yName: 'Vertical axis', group: true, agg: false, lines: true }),
  T('spread', 'bubble', 'Bubble', 'circle-dot-dashed', 'Three numbers for each point', 'bubbles', { fam: 'xy', x: 'num', xName: 'Horizontal axis', roles: ['Vertical axis', 'Size'], group: true, agg: false, lines: true }),
  T('spread', 'trend', 'Scatter with trend', 'trending-up', 'Points and the line through them', 'points', { fam: 'xy', x: 'num', xName: 'Horizontal axis', one: true, agg: false, lines: true }),
  T('spread', 'path', 'Connected points', 'route', 'Points joined in the order of the rows', 'journey', { fam: 'xy', x: 'num', xName: 'Horizontal axis', one: true, group: true, agg: false, lines: true }),
  T('spread', 'heat', 'Heatmap', 'grid-3x3', 'A grid, darker where there is more', 'week', { ...free, needX: true }),
  T('spread', 'hist', 'Histogram', 'chart-column-big', 'How often each value comes up', 'values', { fam: 'dist', x: null, one: true, agg: false, bins: true }),
  T('spread', 'box', 'Box plot', 'chart-candlestick', 'The middle half, the median and the rest', 'groups', { fam: 'dist', x: 'split', xName: 'Groups', agg: false }),
  T('spread', 'violin', 'Violin', 'audio-waveform', 'The shape of the values', 'groups', { fam: 'dist', x: 'split', xName: 'Groups', agg: false }),
  T('spread', 'dots', 'Strip plot', 'grip-vertical', 'Every value as a dot', 'groups', { fam: 'dist', x: 'split', xName: 'Groups', agg: false, lines: true }),

  // Steps and plans
  T('flow', 'funnel', 'Funnel', 'funnel', 'How many are left after each step', 'funnel', { one: true, needX: true }),
  T('flow', 'pyramid', 'Pyramid', 'pyramid', 'Levels, one on top of the other', 'levels', { one: true, needX: true }),
  T('flow', 'waterfall', 'Waterfall', 'chart-no-axes-column-increasing', 'What added and what took away', 'cash', { one: true, needX: true }),
  T('flow', 'sankey', 'Flow', 'git-merge', 'How much goes from where to where', 'links', { one: true, group: true, needX: true, needGroup: true, xName: 'From', groupName: 'To' }),
  T('flow', 'timeline', 'Timeline', 'chart-gantt', 'Tasks between their start and end', 'tasks', { fam: 'span', xName: 'Names', roles: ['Start', 'End'], dates: true, opt: 1, group: true, groupName: 'Colors by', agg: false, needX: true }),

  // Single numbers
  T('single', 'number', 'Number', 'hash', 'One figure, large', 'months', { fam: 'num', x: null, one: true, whole: true }),
  T('single', 'numtrend', 'Number with trend', 'trending-up', 'The latest figure and how it got there', 'months', { one: true, lines: true }),
  T('single', 'tiles', 'Number cards', 'layout-grid', 'A card for each label', 'five', { one: true, sort: true }),
  T('single', 'gauge', 'Gauge', 'gauge', 'A dial that fills up to a goal', 'goal', { fam: 'num', x: null, one: true, whole: true, goal: true }),
  T('single', 'ring', 'Progress ring', 'circle-dashed', 'A ring that closes at the goal', 'goal', { fam: 'num', x: null, one: true, whole: true, goal: true }),
  T('single', 'progress', 'Progress bars', 'align-left', 'Several goals, one under the other', 'goals', { one: true, goal: true, needX: true, sort: true }),
];

const BY = new Map(CHART_TYPES.map((t) => [t.key, t]));
export const chartType = (key) => BY.get(key) || BY.get('bar');
export const isChartType = (key) => BY.has(key);

// ---------- sample numbers ----------

const S = (cols, rows, cfg = {}) => ({ cols: cols.map((c, i) => { const [name, kind = i ? 'number' : 'text'] = [].concat(c); return { id: `c${i + 1}`, name, kind }; }), rows: rows.map((r) => r.map(String)), cfg });
const YS = (n) => Array.from({ length: n }, (_, i) => `c${i + 2}`);

const seeded = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const bell = (r) => (r() + r() + r() + r() - 2) / 2;

/** Numbers for a new chart, chosen to show the type well. cfg has the columns in use. */
export const SAMPLES = {
  cats: () => S(['Day', 'Visitors'], [['Mon', 42], ['Tue', 58], ['Wed', 51], ['Thu', 73], ['Fri', 88], ['Sat', 64]]),
  names: () => S(['Product', 'Sales'], [['Desk lamp', 128], ['Notebook', 96], ['Backpack', 74], ['Water bottle', 52], ['Pen set', 31], ['Umbrella', 18]]),
  multi: () => S(['Quarter', 'Online', 'Shop', 'Partners'], [['Q1', 40, 32, 14], ['Q2', 52, 30, 20], ['Q3', 61, 34, 26], ['Q4', 78, 41, 30]], { ys: YS(3) }),
  gap: () => S(['Team', 'Last year', 'This year'], [['Support', 62, 81], ['Sales', 55, 68], ['Design', 48, 74], ['Product', 70, 77]], { ys: YS(2) }),
  range: () => S(['Role', 'Lowest', 'Highest'], [['Junior', 24, 38], ['Mid-level', 34, 55], ['Senior', 48, 76], ['Lead', 62, 92]], { ys: YS(2) }),
  change: () => S(['Area', 'Change'], [['Search', 18], ['Email', 9], ['Social', -6], ['Ads', -14], ['Direct', 4]]),
  sides: () => S(['Age', 'Women', 'Men'], [['60+', 14, 11], ['45 to 59', 22, 20], ['30 to 44', 31, 33], ['18 to 29', 26, 29], ['Under 18', 17, 18]], { ys: YS(2) }),
  target: () => S(['Goal', 'Now', 'Target'], [['Sign-ups', 86, 100], ['Calls', 64, 50], ['Reviews', 38, 60], ['Orders', 72, 80]], { ys: YS(2) }),
  skills: () => S(['Quality', 'Option A', 'Option B'], [['Price', 7, 5], ['Quality', 6, 9], ['Speed', 8, 6], ['Support', 5, 8], ['Range', 7, 6]], { ys: YS(2) }),
  five: () => S(['Area', 'Points'], [['Reading', 86], ['Writing', 72], ['Speaking', 58], ['Listening', 44]]),
  months: () => S(['Month', 'Income', 'Costs'], [['Jan', 32, 24], ['Feb', 36, 26], ['Mar', 34, 25], ['Apr', 45, 29], ['May', 52, 31], ['Jun', 61, 35]], { ys: YS(2) }),
  steps: () => S(['Month', 'Price'], [['Jan', 9], ['Feb', 9], ['Mar', 12], ['Apr', 12], ['May', 15], ['Jun', 14]]),
  stream: () => S(['Year', 'Pop', 'Rock', 'Jazz', 'Folk'], [['2018', 20, 34, 10, 8], ['2019', 26, 31, 12, 9], ['2020', 35, 26, 11, 14], ['2021', 44, 22, 15, 18], ['2022', 40, 25, 20, 15], ['2023', 48, 28, 18, 12]], { ys: YS(4) }),
  temps: () => S(['Month', 'Low', 'High'], [['Jan', 9, 19], ['Mar', 12, 24], ['May', 18, 32], ['Jul', 23, 36], ['Sep', 21, 33], ['Nov', 14, 25]], { ys: YS(2) }),
  plan: () => S(['Month', 'Sales', 'Plan'], [['Jan', 31, 30], ['Feb', 38, 35], ['Mar', 36, 40], ['Apr', 49, 45], ['May', 55, 50]], { ys: YS(2) }),
  before: () => S(['When', 'North', 'South', 'West'], [['Before', 34, 52, 45], ['After', 58, 47, 63]], { ys: YS(3) }),
  rank: () => S(['Week', 'Red', 'Blue', 'Green', 'Gold'], [['1', 12, 18, 9, 15], ['2', 20, 17, 12, 16], ['3', 24, 19, 26, 18], ['4', 30, 21, 28, 33]], { ys: YS(4) }),
  days: () => {
    const now = new Date();
    const r = seeded(7);
    const pad = (n) => String(n).padStart(2, '0');
    const rows = [];
    for (let i = 118; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      if (r() > 0.28) rows.push([`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, Math.ceil(r() * r() * 9)]);
    }
    return S([['Date', 'date'], 'Pages read'], rows, { agg: 'sum' });
  },
  stock: () => S(['Day', 'Open', 'High', 'Low', 'Close'], [['Mon', 50, 56, 48, 54], ['Tue', 54, 58, 51, 52], ['Wed', 52, 55, 46, 48], ['Thu', 48, 57, 47, 56], ['Fri', 56, 63, 55, 61], ['Sat', 61, 64, 57, 59]], { ys: YS(4) }),
  parts: () => S(['Part', 'Share'], [['Rent', 42], ['Food', 24], ['Travel', 14], ['Savings', 12], ['Other', 8]]),
  many: () => S(['Topic', 'Notes'], [['Work', 64], ['Ideas', 41], ['Recipes', 30], ['Travel', 24], ['Books', 19], ['Health', 14], ['Money', 11], ['Home', 8], ['Gifts', 5]]),
  points: () => { const r = seeded(11); return S([['Hours', 'number'], 'Score'], Array.from({ length: 24 }, () => { const x = 1 + r() * 9; return [x.toFixed(1), Math.round(32 + x * 5.4 + bell(r) * 24)]; })); },
  bubbles: () => S(['City', 'Income', 'Happiness', 'People'], [['A', 22, 48, 9], ['B', 34, 61, 22], ['C', 41, 55, 4], ['D', 52, 70, 14], ['E', 63, 66, 30], ['F', 71, 82, 7]], { labelCol: 'c2', ys: ['c3', 'c4'], nameCol: 'c1' }),
  journey: () => S(['Year', 'Hours worked', 'Income'], [['2019', 38, 20], ['2020', 44, 26], ['2021', 47, 38], ['2022', 41, 47], ['2023', 35, 52], ['2024', 32, 61]], { labelCol: 'c2', ys: ['c3'], nameCol: 'c1' }),
  week: () => { const r = seeded(5); return S(['Hour', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'], ['9:00', '11:00', '13:00', '15:00', '17:00'].map((t, i) => [t, ...Array.from({ length: 5 }, (_, j) => Math.round(8 + 34 * Math.exp(-((i - 2) ** 2 + (j - 3) ** 2) / 4) + r() * 8))]), { ys: YS(5) }); },
  values: () => { const r = seeded(3); return S([['Minutes', 'number']], Array.from({ length: 90 }, () => [Math.round(42 + bell(r) * 34)]), { labelCol: null, ys: ['c1'] }); },
  groups: () => { const r = seeded(9); return S(['Class', 'Score'], ['Class A', 'Class B', 'Class C'].flatMap((g, i) => Array.from({ length: 18 }, () => [g, Math.round(58 + i * 9 + bell(r) * (38 - i * 8))]))); },
  funnel: () => S(['Step', 'People'], [['Visited', 1200], ['Signed up', 640], ['Tried it', 390], ['Paid', 150]]),
  levels: () => S(['Level', 'People'], [['Leads', 6], ['Managers', 18], ['Seniors', 45], ['Team', 120]]),
  cash: () => S(['Step', 'Amount'], [['Start', 60], ['Sales', 45], ['Services', 18], ['Wages', -38], ['Rent', -14]]),
  links: () => S(['From', ['To', 'text'], 'Amount'], [['Search', 'Home', 42], ['Search', 'Shop', 28], ['Email', 'Shop', 24], ['Email', 'Blog', 9], ['Social', 'Home', 16], ['Social', 'Blog', 22]], { group: 'c2', ys: ['c3'], agg: 'sum' }),
  tasks: () => {
    const now = new Date();
    const day = (n) => { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    return S(['Task', ['Start', 'date'], ['End', 'date'], ['Team', 'text']], [['Research', day(-12), day(-5), 'Product'], ['Design', day(-7), day(4), 'Design'], ['Build', day(0), day(16), 'Product'], ['Test', day(12), day(20), 'Product'], ['Launch', day(21), day(21), 'Design']], { ys: ['c2', 'c3'], group: 'c4' });
  },
  goal: () => S([['Raised', 'number']], [[1800], [2400], [2650]], { labelCol: null, ys: ['c1'], agg: 'sum', goal: 10000 }),
  goals: () => S(['Goal', 'Done'], [['Read 100 books', 64], ['Run 100 times', 81], ['Save 100 days', 37], ['Write 100 pages', 100]], { goal: 100 }),
};

/** A new chart's own numbers and settings, from the type's sample. */
export function sampleChart(kind) {
  const t = chartType(kind);
  const { cols, rows, cfg } = SAMPLES[t.sample]();
  const ys = cfg.ys || ['c2'];
  return {
    kind: t.key, table: null, labelCol: t.x === null ? null : 'c1', group: null, agg: t.key === 'number' ? 'sum' : 'none', ...cfg,
    ys: t.one ? ys.slice(0, 1) : ys, data: { cols, rows },
  };
}
