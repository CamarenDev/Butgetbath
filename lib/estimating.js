// Pure estimating logic for bathroom remodels: price book, quantity takeoff, totals and contract templates.
// Money is integer cents. Percentages are basis points (1% = 100).

const { SEED_MORE, takeoff, takeoffPlan } = require('./bathroom');

const KINDS = ['material', 'labor', 'equipment', 'subcontractor', 'other'];
const KIND_LABELS = { material: 'Materials', labor: 'Labor', equipment: 'Equipment', subcontractor: 'Subcontractors', other: 'Other costs' };
const TIERS = ['good', 'better', 'best'];
const UNITS = ['ea', 'sf', 'sqyd', 'lf', 'hr', 'day', 'wk', 'ls', 'mi', 'cy', 'ton', 'gal', 'lb', 'box', 'bag', 'roll', 'sheet', 'board'];

// [code, category, name, kind, unit, cost $, waste %, tier]. Starting prices (northern IL budget-to-midrange contractor cost); edit them in the price book.
const SEED_BASE = [
  ['demo-bath', 'Demolition', 'Demolition & haul-away, full bathroom', 'labor', 'ea', 550, 0, ''],
  ['demo-tub', 'Demolition', 'Remove tub or shower surround', 'labor', 'ea', 225, 0, ''],
  ['demo-floor', 'Demolition', 'Remove existing flooring', 'labor', 'sf', 2, 0, ''],
  ['dumpster', 'Demolition', 'Dumpster / disposal', 'other', 'ea', 350, 0, ''],
  ['protect', 'Demolition', 'Floor, dust and path protection', 'other', 'ea', 65, 0, ''],
  ['lead-safe', 'Demolition', 'Lead-safe (RRP) compliance, homes built before 1978', 'other', 'ea', 250, 0, ''],
  ['framing', 'Framing & backer', 'Framing, blocking and subfloor repairs', 'labor', 'hr', 65, 0, ''],
  ['backer-mat', 'Framing & backer', 'Cement backer board', 'material', 'sf', 1.2, 10, ''],
  ['backer-lab', 'Framing & backer', 'Install backer board', 'labor', 'sf', 1.6, 0, ''],
  ['drywall-mat', 'Framing & backer', 'Moisture-resistant drywall', 'material', 'sf', 0.85, 10, ''],
  ['drywall-lab', 'Framing & backer', 'Hang, tape and finish drywall', 'labor', 'sf', 2.25, 0, ''],
  ['waterproof-mat', 'Waterproofing', 'Waterproofing membrane', 'material', 'sf', 1.65, 10, ''],
  ['waterproof-lab', 'Waterproofing', 'Install waterproofing & flood test', 'labor', 'sf', 1.4, 0, ''],
  ['pan', 'Waterproofing', 'Shower pan / curb kit', 'material', 'ea', 260, 0, ''],
  ['floor-tile', 'Tile', 'Floor tile', 'material', 'sf', 2.25, 12, 'good'],
  ['floor-tile', 'Tile', 'Floor tile', 'material', 'sf', 4, 12, 'better'],
  ['floor-tile', 'Tile', 'Floor tile', 'material', 'sf', 7.5, 12, 'best'],
  ['wall-tile', 'Tile', 'Wall tile', 'material', 'sf', 2, 12, 'good'],
  ['wall-tile', 'Tile', 'Wall tile', 'material', 'sf', 3.75, 12, 'better'],
  ['wall-tile', 'Tile', 'Wall tile', 'material', 'sf', 7, 12, 'best'],
  ['tile-setting', 'Tile', 'Mortar, grout, sealer and spacers', 'material', 'sf', 0.95, 5, ''],
  ['floor-tile-lab', 'Tile', 'Install floor tile', 'labor', 'sf', 6.5, 0, ''],
  ['wall-tile-lab', 'Tile', 'Install wall tile', 'labor', 'sf', 8.5, 0, ''],
  ['trim-edge', 'Tile', 'Metal tile edge trim', 'material', 'lf', 4, 5, ''],
  ['niche', 'Tile', 'Shower niche, framed and waterproofed', 'labor', 'ea', 195, 0, ''],
  ['heat-mat', 'Tile', 'Electric radiant floor heat mat & thermostat', 'material', 'sf', 9.5, 5, ''],
  ['heat-lab', 'Tile', 'Install radiant floor heat', 'labor', 'sf', 3, 0, ''],
  ['vanity', 'Fixtures', 'Vanity with top', 'material', 'ea', 295, 0, 'good'],
  ['vanity', 'Fixtures', 'Vanity with top', 'material', 'ea', 550, 0, 'better'],
  ['vanity', 'Fixtures', 'Vanity with top', 'material', 'ea', 1150, 0, 'best'],
  ['vanity-lab', 'Fixtures', 'Install vanity, sink and faucet', 'labor', 'ea', 200, 0, ''],
  ['faucet', 'Fixtures', 'Vanity faucet', 'material', 'ea', 75, 0, 'good'],
  ['faucet', 'Fixtures', 'Vanity faucet', 'material', 'ea', 140, 0, 'better'],
  ['faucet', 'Fixtures', 'Vanity faucet', 'material', 'ea', 280, 0, 'best'],
  ['toilet', 'Fixtures', 'Toilet', 'material', 'ea', 175, 0, 'good'],
  ['toilet', 'Fixtures', 'Toilet', 'material', 'ea', 275, 0, 'better'],
  ['toilet', 'Fixtures', 'Toilet', 'material', 'ea', 520, 0, 'best'],
  ['toilet-lab', 'Fixtures', 'Install toilet', 'labor', 'ea', 125, 0, ''],
  ['tub', 'Fixtures', 'Bathtub, 60 in', 'material', 'ea', 350, 0, 'good'],
  ['tub', 'Fixtures', 'Bathtub, 60 in', 'material', 'ea', 625, 0, 'better'],
  ['tub', 'Fixtures', 'Bathtub, 60 in', 'material', 'ea', 1350, 0, 'best'],
  ['tub-lab', 'Fixtures', 'Install bathtub', 'labor', 'ea', 425, 0, ''],
  ['shower-valve', 'Fixtures', 'Shower valve, trim and head', 'material', 'ea', 145, 0, 'good'],
  ['shower-valve', 'Fixtures', 'Shower valve, trim and head', 'material', 'ea', 240, 0, 'better'],
  ['shower-valve', 'Fixtures', 'Shower valve, trim and head', 'material', 'ea', 460, 0, 'best'],
  ['shower-valve-lab', 'Fixtures', 'Install shower valve and trim', 'labor', 'ea', 300, 0, ''],
  ['shower-drain', 'Fixtures', 'Shower drain', 'material', 'ea', 65, 0, ''],
  ['glass', 'Fixtures', 'Shower door / glass', 'material', 'ea', 450, 0, 'good'],
  ['glass', 'Fixtures', 'Shower door / glass', 'material', 'ea', 750, 0, 'better'],
  ['glass', 'Fixtures', 'Shower door / glass', 'material', 'ea', 1250, 0, 'best'],
  ['mirror', 'Fixtures', 'Mirror or medicine cabinet', 'material', 'ea', 65, 0, 'good'],
  ['mirror', 'Fixtures', 'Mirror or medicine cabinet', 'material', 'ea', 130, 0, 'better'],
  ['mirror', 'Fixtures', 'Mirror or medicine cabinet', 'material', 'ea', 260, 0, 'best'],
  ['accessories', 'Fixtures', 'Towel bars, paper holder and hooks', 'material', 'ea', 55, 0, 'good'],
  ['accessories', 'Fixtures', 'Towel bars, paper holder and hooks', 'material', 'ea', 95, 0, 'better'],
  ['accessories', 'Fixtures', 'Towel bars, paper holder and hooks', 'material', 'ea', 180, 0, 'best'],
  ['accessories-lab', 'Fixtures', 'Install accessories', 'labor', 'ea', 75, 0, ''],
  ['plumb-rough', 'Plumbing', 'Plumbing rough-in changes (licensed plumber)', 'subcontractor', 'ea', 950, 0, ''],
  ['fan', 'Electrical', 'Exhaust fan', 'material', 'ea', 85, 0, 'good'],
  ['fan', 'Electrical', 'Exhaust fan', 'material', 'ea', 150, 0, 'better'],
  ['fan', 'Electrical', 'Exhaust fan', 'material', 'ea', 280, 0, 'best'],
  ['fan-lab', 'Electrical', 'Install exhaust fan and duct', 'labor', 'ea', 175, 0, ''],
  ['light', 'Electrical', 'Vanity light fixture', 'material', 'ea', 65, 0, 'good'],
  ['light', 'Electrical', 'Vanity light fixture', 'material', 'ea', 125, 0, 'better'],
  ['light', 'Electrical', 'Vanity light fixture', 'material', 'ea', 240, 0, 'best'],
  ['light-lab', 'Electrical', 'Install vanity light', 'labor', 'ea', 100, 0, ''],
  ['recessed', 'Electrical', 'Recessed LED light, installed', 'material', 'ea', 28, 0, ''],
  ['recessed-lab', 'Electrical', 'Install recessed light', 'labor', 'ea', 65, 0, ''],
  ['electric-sub', 'Electrical', 'Electrical circuits, GFCI and code upgrades (licensed electrician)', 'subcontractor', 'ea', 475, 0, ''],
  ['paint-mat', 'Finish', 'Paint and primer', 'material', 'ea', 65, 0, ''],
  ['paint-lab', 'Finish', 'Paint walls, ceiling and trim', 'labor', 'ea', 325, 0, ''],
  ['trim-mat', 'Finish', 'Baseboard and casing', 'material', 'lf', 2.5, 8, ''],
  ['trim-lab', 'Finish', 'Install baseboard and casing', 'labor', 'lf', 3.5, 0, ''],
  ['sundries', 'Finish', 'Sundries: caulk, fasteners, adhesives', 'material', 'ea', 85, 0, ''],
  ['clean', 'Finish', 'Final cleaning', 'labor', 'ea', 110, 0, ''],
  ['equipment', 'Equipment', 'Equipment rental (wet saw, mixer, etc.)', 'equipment', 'day', 50, 0, ''],
  ['permit', 'Permits', 'Permit and inspection fees', 'other', 'ea', 225, 0, '']
];
const SEED = [...SEED_BASE, ...SEED_MORE];

// Previous default starter prices in cents; existing DB rows matching these are updated once so unedited books adopt budget-calibrated pricing.
const SEED_PREV_DOLLARS = {
  'demo-bath:': 1200, 'demo-tub:': 350, 'demo-floor:': 2.5, 'dumpster:': 450, 'protect:': 120, 'lead-safe:': 400,
  'framing:': 75, 'backer-mat:': 1.6, 'backer-lab:': 2.25, 'drywall-mat:': 0.9, 'drywall-lab:': 2.75,
  'waterproof-mat:': 2.4, 'waterproof-lab:': 2, 'pan:': 380,
  'floor-tile:good': 3.5, 'floor-tile:better': 7, 'floor-tile:best': 14,
  'wall-tile:good': 3, 'wall-tile:better': 6.5, 'wall-tile:best': 13, 'tile-setting:': 1.4,
  'floor-tile-lab:': 9, 'wall-tile-lab:': 12, 'trim-edge:': 6, 'niche:': 325, 'heat-mat:': 12, 'heat-lab:': 4,
  'vanity:good': 450, 'vanity:better': 1100, 'vanity:best': 2400, 'vanity-lab:': 275,
  'faucet:good': 110, 'faucet:better': 220, 'faucet:best': 450,
  'toilet:good': 220, 'toilet:better': 380, 'toilet:best': 750, 'toilet-lab:': 150,
  'tub:good': 450, 'tub:better': 900, 'tub:best': 2200, 'tub-lab:': 650,
  'shower-valve:good': 200, 'shower-valve:better': 380, 'shower-valve:best': 800, 'shower-valve-lab:': 450, 'shower-drain:': 95,
  'glass:good': 380, 'glass:better': 1100, 'glass:best': 1800,
  'mirror:good': 90, 'mirror:better': 220, 'mirror:best': 450,
  'accessories:good': 80, 'accessories:better': 150, 'accessories:best': 300, 'accessories-lab:': 100,
  'plumb-rough:': 1400, 'fan:good': 110, 'fan:better': 220, 'fan:best': 420, 'fan-lab:': 250,
  'light:good': 90, 'light:better': 200, 'light:best': 400, 'light-lab:': 140,
  'recessed:': 38, 'recessed-lab:': 85, 'electric-sub:': 650,
  'paint-mat:': 90, 'paint-lab:': 450, 'trim-mat:': 4, 'trim-lab:': 5, 'sundries:': 150, 'clean:': 180, 'equipment:': 60, 'permit:': 350,
  'lg-carry:': 65, 'lg-trip:': 65, 'lg-fuel:': 30, 'lg-truck:': 135, 'lg-delivery:': 95, 'lg-elevator:': 125, 'lg-street-permit:': 75,
  'lg-dumpster-10:': 425, 'lg-dumpster-15:': 495, 'lg-dumpster-20:': 575, 'lg-dumpster-30:': 695, 'lg-overage:': 85,
  'lg-haul-labor:': 65, 'lg-haul-fee:': 75, 'lg-junk:': 48, 'lg-stage:': 65, 'lg-drive:': 65, 'lg-mileage:': 0.7, 'lg-cleaning:': 195,
  'demo-ceiling:': 2, 'demo-walls:': 2.75, 'demo-gut-floor:': 3, 'gut-haul:': 475, 'stud-inspect:': 75,
  'rough-electric-full:': 1800, 'rough-plumb-full:': 2600, 'gut-cleanup:': 350, 'demo-wall:': 650, 'asbestos-test:': 275,
  'stairs-access:': 65, 'portable-toilet:': 180, 'mold:': 1500, 'dust-barrier:': 95,
  'subfloor-mat:': 2.4, 'subfloor-lab:': 3, 'leveler:': 1.8, 'leveler-lab:': 1.5, 'underlay:': 2.2, 'underlay-lab:': 1.2,
  'insulation:': 1.1, 'insulation-lab:': 1, 'soundproof:': 1.9, 'soundproof-lab:': 1.4, 'ceiling-drywall:': 1, 'ceiling-drywall-lab:': 3,
  'bench-mat:': 220, 'bench-lab:': 450, 'pan-lab:': 450, 'curbless:': 900,
  'linear-drain:good': 280, 'linear-drain:better': 450, 'linear-drain:best': 750,
  'shower-prefab:good': 380, 'shower-prefab:better': 650, 'shower-prefab:best': 1200,
  'surround-kit:good': 400, 'surround-kit:better': 750, 'surround-kit:best': 1400, 'surround-lab:': 750,
  'accent-tile:good': 9, 'accent-tile:better': 18, 'accent-tile:best': 35, 'accent-lab:': 16,
  'shower-floor-tile:good': 8, 'shower-floor-tile:better': 14, 'shower-floor-tile:best': 26, 'shower-floor-lab:': 18,
  'epoxy-grout:': 2.2, 'tile-base:good': 4, 'tile-base:better': 8, 'tile-base:best': 16, 'tile-base-lab:': 8,
  'tile-pattern:': 4.5, 'threshold:': 45, 'threshold-lab:': 60,
  'lvp:good': 2.2, 'lvp:better': 3.6, 'lvp:best': 5.5, 'lvp-lab:': 3.5,
  'sheet-vinyl:good': 1.8, 'sheet-vinyl:better': 3, 'sheet-vinyl:best': 5, 'sheet-vinyl-lab:': 2.5, 'transition:': 28,
  'vanity-double:good': 800, 'vanity-double:better': 1900, 'vanity-double:best': 3800, 'vanity-double-lab:': 450, 'vanity-trap:': 60,
  'hardware:good': 20, 'hardware:better': 45, 'hardware:best': 100, 'angle-stops:': 22, 'angle-stops-lab:': 40,
  'toilet-kit:': 45, 'toilet-supply:': 15, 'toilet-seat:good': 25, 'toilet-seat:better': 60, 'toilet-seat:best': 140,
  'toilet-rebuild-lab:': 95, 'flange:': 35, 'flange-lab:': 120, 'bidet-seat:': 350, 'bidet-seat-lab:': 120, 'tub-drain:': 65,
  'hand-shower:good': 90, 'hand-shower:better': 200, 'hand-shower:best': 420, 'hand-shower-lab:': 80,
  'rain-head:good': 120, 'rain-head:better': 280, 'rain-head:best': 600, 'rain-head-lab:': 100,
  'body-spray:': 450, 'body-spray-lab:': 350, 'grab-bar:': 60, 'grab-lab:': 95, 'glass-curtain:': 55,
  'glass-slider:good': 250, 'glass-slider:better': 420, 'glass-slider:best': 700,
  'glass-panel:good': 450, 'glass-panel:better': 800, 'glass-panel:best': 1400, 'glass-lab:': 350,
  'towel-warmer:': 280, 'towel-warmer-lab:': 150, 'linen:good': 220, 'linen:better': 480, 'linen:best': 1100, 'linen-lab:': 180,
  'shelves:': 75, 'shelves-lab:': 80, 'medicine-recess:': 260, 'smart-mirror:': 450, 'smart-mirror-lab:': 120,
  'repipe:': 1100, 'drain-relocate:': 1100, 'cast-iron:': 1900, 'ejector:': 2400,
  'fan-heater:': 260, 'duct:': 12, 'gfci:': 28, 'gfci-lab:': 75, 'switch:': 38, 'switch-lab:': 65,
  'shower-light:': 70, 'shower-light-lab:': 120, 'smoke:': 45, 'smoke-lab:': 55, 'panel-upgrade:': 2200,
  'door:good': 120, 'door:better': 220, 'door:best': 420, 'door-lab:': 250,
  'door-hardware:good': 35, 'door-hardware:better': 70, 'door-hardware:best': 140,
  'pocket-door:': 320, 'pocket-door-lab:': 550, 'door-widen:': 750,
  'window:good': 350, 'window:better': 650, 'window:best': 1200, 'window-lab:': 400, 'window-wrap:': 300,
  'wainscot:': 4.5, 'wainscot-lab:': 5, 'wallpaper:': 3.5, 'wallpaper-lab:': 4,
  'pm:': 85, 'punch:': 75, 'delivery:': 150, 'permit-plumbing:': 125, 'permit-electrical:': 125, 'condo-fees:': 250
};
const CALIBRATION_PREV = Object.entries(SEED_PREV_DOLLARS).map(([k, d]) => {
  const [code, tier] = k.split(':');
  return [code, tier || '', Math.round(d * 100)];
});

const DEFAULT_SETTINGS = { handyman_rate: '65', licensed_rate: '110', labor_burden_pct: '30', handyman_min_hours: '2', region_factor_pct: '100', weekend_premium_pct: '0', work_start: '08:00', work_end: '16:30', lunch_min: '30', break_min: '30', work_saturday: '0', prices_updated: '2026-12-12', price_source: 'Northern IL budget-to-midrange contractor rates anchored to local supply & Home Depot retail pricing (Kane, Kendall, DuPage, DeKalb).', price_verified: '0', price_verification_status: 'provisional', markup_pct: '22', tax_pct: '0', contingency_pct: '5', deposit_pct: '30', valid_days: '30', overhead_pct: '10', target_margin_pct: '18', min_margin_pct: '8', finance_apr: '9.99', water_cost_per_1000gal: '10', kwh_cost: '0.16', terms: 'Payment is due as invoiced. A deposit is due at signing to schedule the work and order materials. Changes to the scope are priced and approved in writing as change orders before work begins. Unforeseen conditions behind walls and floors, such as rot, mold, outdated wiring or plumbing, are not included unless listed and will be quoted separately for approval.', exclusions: 'Items not listed above, hidden or pre-existing damage, asbestos or mold remediation, structural changes, and furniture moving are excluded.' };

const round = n => Math.round(n);
const finite = (value, label) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label} must be a finite number.`);
  return value;
};
const nonnegative = (value, label, max = Number.MAX_SAFE_INTEGER) => {
  const number = finite(value, label);
  if (number < 0 || number > max) throw new RangeError(`${label} must be between 0 and ${max}.`);
  return number;
};
const basisPoints = (value, label, max = 100000) => {
  const number = nonnegative(value, label, max);
  if (!Number.isInteger(number)) throw new RangeError(`${label} must be an integer number of basis points.`);
  return number;
};
const bp = pct => {
  const number = pct === '' || pct == null || typeof pct === 'boolean' || typeof pct === 'object' ? Number.NaN : Number(pct);
  return Math.round(nonnegative(number, 'percentage', 1000) * 100);
};

// Line cost = quantity (plus waste) x unit cost. Line price adds markup (overhead and profit).
function lineAmounts(item, markupBp) {
  if (!KINDS.includes(item.kind)) throw new RangeError('item kind is not supported.');
  if (!UNITS.includes(item.unit)) throw new RangeError('item unit is not supported.');
  const qty = nonnegative(item.qty, 'item quantity', 100000);
  const wasteBp = basisPoints(item.waste_bp ?? 0, 'item waste', 5000);
  const costCents = nonnegative(item.cost_cents, 'item cost', 1000000000);
  const markup = basisPoints(markupBp, 'markup');
  if (!Number.isInteger(costCents)) throw new RangeError('item cost must be an integer number of cents.');
  const cost = round(qty * (1 + wasteBp / 10000) * costCents);
  return { cost, price: round(cost * (1 + markup / 10000)) };
}

function computeTotals(estimate, items, paidCents = 0) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array.');
  const contingencyBp = basisPoints(estimate.contingency_bp, 'contingency', 10000);
  const depositBp = basisPoints(estimate.deposit_bp, 'deposit', 10000);
  const discountCents = nonnegative(estimate.discount_cents, 'discount');
  const paid = nonnegative(paidCents, 'paid amount');
  if (!Number.isInteger(paid) || !Number.isInteger(discountCents)) throw new RangeError('Money amounts must be integer cents.');
  const lines = items.map(item => {
    const amounts = lineAmounts(item, estimate.markup_bp);
    basisPoints(item.waste_bp ?? 0, 'item waste', 5000);
    const included = !item.optional || Boolean(item.accepted);
    return { id: item.id, section: item.section, kind: item.kind, name: item.name, qty: item.qty, unit: item.unit, waste_bp: item.waste_bp, cost_cents: item.cost_cents, optional: Boolean(item.optional), accepted: Boolean(item.accepted), included, ...amounts };
  });
  const counted = lines.filter(l => l.included);
  const costCents = counted.reduce((a, l) => a + l.cost, 0);
  const subtotal = counted.reduce((a, l) => a + l.price, 0);
  const contingency = round(subtotal * contingencyBp / 10000);
  const discount = Math.min(discountCents, subtotal + contingency);
  const taxable = counted.filter(l => l.kind === 'material').reduce((a, l) => a + l.price, 0);
  const tax = round(taxable * basisPoints(estimate.tax_bp, 'tax', 10000) / 10000);
  const total = subtotal + contingency - discount + tax;
  const byKind = Object.fromEntries(KINDS.map(k => [k, counted.filter(l => l.kind === k).reduce((a, l) => a + l.cost, 0)]));
  const profit = subtotal + contingency - discount - costCents;
  const deposit = Math.min(total, round(total * depositBp / 10000));
  return { lines, totals: { costCents, byKind, subtotalCents: subtotal, contingencyCents: contingency, discountCents: discount, taxCents: tax, totalCents: total, depositCents: deposit, profitCents: profit, marginPct: total ? Math.round(profit / total * 1000) / 10 : 0, paidCents: paid, balanceCents: Math.max(0, total - paid), depositDueCents: Math.max(0, deposit - paid) } };
}

const money = c => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Starting-point legal documents. Fields are filled in server-side; the business should have an attorney review them.
function documentTemplates({ company, customer, estimate, totals, today }) {
  const who = customer?.name || 'Customer', where = customer?.address || 'the project address';
  const head = `${company} ("Contractor") and ${who} ("Owner") agree as follows for the work at ${where}, described in estimate ${estimate.number} dated ${today}.`;
  return {
    contract: ['Home Remodeling Contract', `${head}\n\n1. Scope of work. The Contractor will perform the work and furnish the materials listed in estimate ${estimate.number} ("Estimate"), which is part of this contract. Work not listed is not included.\n\n2. Price and payment. The contract price is ${money(totals.totalCents)}. A deposit of ${money(totals.depositCents)} is due at signing. The balance is due on completion unless the Estimate states a payment schedule.\n\n3. Changes. Any change to the scope, finishes or price must be agreed in a written change order signed by both parties before the work begins.\n\n4. Schedule. Start and completion dates are estimates and depend on material availability, weather, inspections and Owner decisions. The Contractor is not liable for delays outside its control.\n\n5. Hidden conditions. If concealed damage or code problems are found, the Contractor will notify the Owner and quote the extra work before proceeding.\n\n6. Owner responsibilities. The Owner will provide access to the work area, utilities, and a clear working space, and will choose any unselected materials in time to avoid delays.\n\n7. Insurance and permits. The Contractor will obtain required permits and maintain required insurance. Permit fees are included only if listed in the Estimate.\n\n8. Warranty. The Contractor warrants its workmanship against defects for one year from completion. Manufacturer warranties apply to products. The warranty does not cover misuse, normal wear or damage by others.\n\n9. Right to cancel. If this contract was signed at the Owner's home or another location that is not the Contractor's regular place of business, the Owner may cancel within three business days of signing by written notice, and any deposit will be refunded.\n\n10. Disputes. The parties will first try to resolve any dispute in good faith. Illinois law governs this contract.\n\nBy typing their name below, each party agrees to be bound by this contract and consents to electronic signatures.`],
    change_order: ['Change Order Authorization', `${head}\n\nThe Owner authorizes the change(s) to the scope of work described in the attached change order estimate. The change order total is ${money(totals.totalCents)} and is added to the contract price. Unless the change order states otherwise, the completion date may be extended by the time needed to perform the added work.\n\nBy typing their name below, the Owner approves the change order and agrees to pay the amount stated.`],
    lien_waiver: ['Partial Lien Waiver', `${head}\n\nUpon receipt of the payment(s) recorded for estimate ${estimate.number}, the Contractor waives and releases any mechanics lien right on the property at ${where} for labor and materials furnished through the date below, to the extent of the amount actually received. This waiver does not cover work performed or payments due after that date.\n\nBy typing their name below, the Contractor's representative confirms this waiver.`],
    completion: ['Certificate of Completion & Final Acceptance', `${head}\n\nThe Owner confirms that the work described in estimate ${estimate.number} is complete and has been inspected, except for any items listed in writing to the Contractor before signing. The Owner acknowledges that the one-year workmanship warranty begins on the date of this certificate.\n\nBy typing their name below, the Owner accepts the completed work.`],
    warranty: ['Workmanship Warranty', `${head}\n\nThe Contractor warrants the workmanship of the work described in estimate ${estimate.number} to be free from defects for one year from the completion date. The Contractor will repair or correct defective workmanship reported in writing within that period. This warranty does not cover damage from misuse, accidents, normal wear, water or settling not caused by the work, or work performed by others. Manufacturer warranties on products remain with the manufacturer.\n\nBy typing their name below, the Owner acknowledges receipt of this warranty.`]
  };
}

module.exports = { KINDS, KIND_LABELS, TIERS, UNITS, SEED, CALIBRATION_PREV, DEFAULT_SETTINGS, bp, computeTotals, takeoff, takeoffPlan, documentTemplates, money, lineAmounts };
