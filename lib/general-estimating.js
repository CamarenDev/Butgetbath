'use strict';

const { lineAmounts } = require('./estimating');

const UNITS = ['ea', 'sf', 'sqyd', 'lf', 'hr', 'day', 'wk', 'ls', 'mi', 'cy', 'ton', 'gal', 'lb', 'box', 'bag', 'roll', 'sheet', 'board'];
const CONVERSIONS = {
  sf_sqyd: { from: 'sf', to: 'sqyd', factor: 1 / 9 },
  sqyd_sf: { from: 'sqyd', to: 'sf', factor: 9 },
  in_lf: { from: 'in', to: 'lf', factor: 1 / 12 },
  lf_in: { from: 'lf', to: 'in', factor: 12 },
  yd_lf: { from: 'yd', to: 'lf', factor: 3 },
  lb_ton: { from: 'lb', to: 'ton', factor: 1 / 2000 },
  ton_lb: { from: 'ton', to: 'lb', factor: 2000 }
};

const FINISHES = [
  { code: 'paint', category: 'Painting', name: 'Interior paint room', unit: 'sf', description: 'Walls and ceiling prep, primer, two coats', materialCents: 45, laborHours: 0.025, wasteBp: 1000 },
  { code: 'drywall', category: 'Drywall', name: 'Hang and finish drywall', unit: 'sf', description: 'Board, fasteners, compound and finish labor', materialCents: 130, laborHours: 0.09, wasteBp: 1000 },
  { code: 'floor-lvp', category: 'Flooring', name: 'Luxury vinyl plank floor', unit: 'sf', description: 'Flooring, transitions, underlayment and labor', materialCents: 400, laborHours: 0.06, wasteBp: 1200 },
  { code: 'floor-tile', category: 'Flooring', name: 'Tile floor installed', unit: 'sf', description: 'Tile, setting materials, grout and labor', materialCents: 900, laborHours: 0.2, wasteBp: 1200 },
  { code: 'door-interior', category: 'Doors', name: 'Interior prehung door', unit: 'ea', description: 'Door allowance, trim, hardware and installation', materialCents: 25000, laborHours: 2, wasteBp: 0 },
  { code: 'window', category: 'Windows', name: 'Replacement window', unit: 'ea', description: 'Window allowance, flashing, trim and installation', materialCents: 60000, laborHours: 2.5, wasteBp: 0 },
  { code: 'deck', category: 'Exterior', name: 'Deck build or replacement', unit: 'sf', description: 'Framing, decking, fasteners and labor', materialCents: 1800, laborHours: 0.35, wasteBp: 1000 },
  { code: 'roof', category: 'Exterior', name: 'Asphalt shingle roof', unit: 'sf', description: 'Underlayment, shingles and tear-off labor', materialCents: 175, laborHours: 0.03, wasteBp: 1000 },
  { code: 'trim', category: 'Carpentry', name: 'Baseboard or casing trim', unit: 'lf', description: 'Trim stock, fasteners, caulk and labor', materialCents: 500, laborHours: 0.1, wasteBp: 800 },
  { code: 'service', category: 'Service & diagnostic', name: 'Service call and diagnosis', unit: 'hr', description: 'Minimum labor visit; add materials separately', materialCents: 0, laborHours: 1, wasteBp: 0 }
];

function convertUnit(qty, from, to) {
  const quantity = Number(qty);
  if (!Number.isFinite(quantity) || quantity < 0) throw new TypeError('Quantity must be a non-negative number.');
  if (from === to) return quantity;
  const direct = CONVERSIONS[`${from}_${to}`];
  if (!direct) throw new RangeError(`Cannot convert ${from} to ${to}.`);
  return quantity * direct.factor;
}

function purchaseQuantity(qty, wasteBp = 0, packSize = 0) {
  const quantity = Number(qty), waste = Number(wasteBp), pack = Number(packSize);
  if (!Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(waste) || waste < 0 || !Number.isFinite(pack) || pack < 0) throw new TypeError('Invalid purchase quantity.');
  const needed = quantity * (1 + waste / 10000);
  return pack > 0 ? Math.ceil(needed / pack) * pack : needed;
}

function assemblyItems(assembly, qty, settings, laborRate = null) {
  if (!assembly) throw new RangeError('Unknown estimate assembly.');
  const count = Number(qty);
  if (!Number.isFinite(count) || count <= 0 || count > 100000) throw new RangeError('Assembly quantity must be between 0 and 100,000.');
  const burden = Math.max(0, Number(settings.labor_burden_pct) || 0) / 100;
  const rate = laborRate == null ? Number(settings.handyman_rate) || 75 : Number(laborRate);
  const items = [{
    section: assembly.category,
    kind: 'material',
    name: assembly.name + (assembly.description ? ` — ${assembly.description}` : ''),
    qty: count,
    unit: assembly.unit,
    cost_cents: assembly.materialCents,
    waste_bp: assembly.wasteBp,
    optional: false,
    accepted: true
  }];
  if (assembly.laborHours > 0 && rate > 0) items.push({
    section: assembly.category,
    kind: 'labor',
    name: `Labor: ${assembly.name}`,
    qty: Math.round(count * assembly.laborHours * 100) / 100,
    unit: 'hr',
    cost_cents: Math.round(rate * (1 + burden) * 100),
    waste_bp: 0,
    optional: false,
    accepted: true
  });
  return items;
}

function generalPlan(inputs = {}, settings = {}) {
  const assemblies = new Map(FINISHES.map(item => [item.code, item]));
  const items = [];
  const notes = ['General construction mode uses editable reference assemblies. Verify site dimensions, local material prices, crew productivity, taxes and permit requirements before sending.'];
  for (const row of Array.isArray(inputs.assemblies) ? inputs.assemblies.slice(0, 100) : []) {
    const assembly = assemblies.get(row.code);
    if (!assembly) continue;
    const qty = Number(row.qty);
    try { items.push(...assemblyItems(assembly, qty, settings, row.laborRate)); }
    catch (error) { throw new RangeError(`${assembly.name}: ${error.message}`); }
  }
  for (const row of Array.isArray(inputs.customItems) ? inputs.customItems.slice(0, 200) : []) {
    const qty = Number(row.qty), cost = Number(row.unitCost);
    const kind = ['material', 'labor', 'equipment', 'subcontractor', 'other'].includes(row.kind) ? row.kind : 'material';
    const unit = UNITS.includes(row.unit) ? row.unit : 'ea';
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100000 || !Number.isFinite(cost) || cost < 0 || cost > 1000000) throw new RangeError('Each custom line needs a valid quantity and unit cost.');
    items.push({ section: String(row.section || 'General').slice(0, 80), kind, name: String(row.name || 'Custom item').slice(0, 200), qty, unit, cost_cents: Math.round(cost * 100), waste_bp: Math.min(5000, Math.max(0, Math.round(Number(row.wastePct || 0) * 100))), optional: Boolean(row.optional), accepted: !row.optional });
  }
  if (!items.length) throw new RangeError('Add at least one assembly or custom line item.');
  const laborHours = items.filter(item => item.kind === 'labor').reduce((sum, item) => sum + item.qty, 0);
  const days = Math.max(1, Math.ceil(laborHours / 8));
  const base = items.reduce((sum, item) => sum + lineAmounts(item, 0).cost, 0);
  return {
    kind: 'general',
    cfg: { jobType: 'general' },
    items,
    notes,
    features: { jobType: 'general', assemblies: (inputs.assemblies || []).map(x => x.code) },
    cost: { base, adjusted: { total: base } },
    schedule: { hours: Math.round(laborHours * 100) / 100, baseHours: laborHours, days, peakCrew: 1, endDate: '', phases: [], shift: { start: '08:00', end: '16:30', saturday: false, lunchMin: 30, breakMin: 30, productiveHours: 7.5 }, weekdayRange: 'Monday to Friday' },
    contingencyPct: Math.max(Number(settings.contingency_pct) || 5, 5),
    logistics: { notes: ['Add access, debris, permits, travel, equipment and delivery as custom lines when they apply.'] }
  };
}

module.exports = { UNITS, CONVERSIONS, FINISHES, convertUnit, purchaseQuantity, assemblyItems, generalPlan };
