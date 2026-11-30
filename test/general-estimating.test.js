const test = require('node:test');
const assert = require('node:assert');
const { convertUnit, purchaseQuantity, generalPlan, FINISHES } = require('../lib/general-estimating');

test('field unit conversions and pack rounding are explicit', () => {
  assert.equal(convertUnit(90, 'sf', 'sqyd'), 10);
  assert.equal(convertUnit(10, 'sqyd', 'sf'), 90);
  assert.equal(convertUnit(24, 'in', 'lf'), 2);
  assert.throws(() => convertUnit(10, 'sf', 'lf'), /Cannot convert/);
  assert.equal(purchaseQuantity(100, 1000, 12), 120);
});

test('general estimates combine assemblies and custom labor or costs', () => {
  const plan = generalPlan({
    assemblies: [{ code: 'floor-lvp', qty: 120 }, { code: 'paint', qty: 500 }],
    customItems: [
      { section: 'Access', kind: 'equipment', name: 'Lift rental', qty: 2, unit: 'day', unitCost: 400 },
      { section: 'Electrical', kind: 'labor', name: 'Licensed electrician', qty: 6, unit: 'hr', unitCost: 125 }
    ]
  }, { handyman_rate: '75', labor_burden_pct: '35', contingency_pct: '5' });
  assert.equal(plan.kind, 'general');
  assert.ok(plan.items.some(item => item.name === 'Lift rental' && item.cost_cents === 40000));
  assert.ok(plan.items.some(item => item.name.includes('Labor: Luxury vinyl plank floor') && item.cost_cents === 10125));
  assert.equal(plan.schedule.hours, 6 + 120 * FINISHES.find(x => x.code === 'floor-lvp').laborHours + 500 * FINISHES.find(x => x.code === 'paint').laborHours);
  assert.throws(() => generalPlan({ assemblies: [], customItems: [] }, {}), /at least one/);
});
