import * as assert from './assert.js';
import { computeBudgetProposal, initialSqueezeState } from '../src/lib/budgeting.js';
import {
  fieldValues,
  allocationValues,
  pinsDifferingFrom,
  pinsFromEdit,
  changedFields,
  fieldLabel,
} from '../src/lib/budgetEdit.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL - ${name}`);
    console.error(e);
  }
}

const commitment = (name, amount) => ({ name, versions: [{ amount, effectiveFrom: '2020-01' }] });
const txs = [
  ...['2026-08', '2026-09', '2026-10'].flatMap((m) => [
    { category: 'Groceries', date: `${m}-10`, amount: 20000 },
    { category: 'Utilities', date: `${m}-05`, amount: 6000 },
    { category: 'Fuel', date: `${m}-12`, amount: 5000 },
  ]),
];
const base = {
  salaryAmount: 200000,
  atMonthKey: '2026-11',
  transactions: txs,
  commitments: [commitment('Rent', 40000), commitment('SIP Savings', 10000), commitment('Miscellaneous', 10000)],
  ccInstallmentPlans: [],
  goals: [
    { id: 'g1', requiredMonthlyContribution: 8000 },
    { id: 'g2', requiredMonthlyContribution: 4000 },
  ],
  squeezeState: { squeezePct: 80, consecutiveHitMonths: 0, wasUnderfunded: true },
};
const compute = (overrides) => computeBudgetProposal({ ...base, overrides });

test('no overrides gives exactly the old calculation', () => {
  const p = compute({});
  assert.equal(p.stickyFixedBudgets.Rent, 40000);
  assert.equal(p.squeezeCategoryBudgets.Groceries, 16000); // 80% of 20,000
  assert.equal(p.goalContributions[0].amount, 8000);
  assert.equal(JSON.stringify(compute(undefined)), JSON.stringify(p));
});

test('a pinned value is used as typed and flows into the totals', () => {
  const p = compute({ 'sticky:Rent': 45000, 'squeeze:Groceries': 12000 });
  assert.equal(p.stickyFixedBudgets.Rent, 45000);
  assert.equal(p.squeezeCategoryBudgets.Groceries, 12000);
  assert.equal(p.fixedCommitmentTotal, compute({}).fixedCommitmentTotal + 5000);
  assert.equal(p.remainingBalance, compute({}).remainingBalance - 5000);
});

test('raising a variable budget lowers the Liquid Savings that gets proposed', () => {
  // (With a roomy salary Liquid Savings sits at its maximum band and can't show the effect.)
  const mid = { ...base, salaryAmount: 110000 };
  const lo = computeBudgetProposal({ ...mid, overrides: {} });
  const hi = computeBudgetProposal({ ...mid, overrides: { 'squeeze:Groceries': 36000 } });
  assert.ok(hi.liquidSavingsAmount < lo.liquidSavingsAmount, `${hi.liquidSavingsAmount} !< ${lo.liquidSavingsAmount}`);
});

test('pinned goals are exempt from automatic cuts; unpinned goals absorb a shortfall', () => {
  // Tight month: salary barely covers fixed costs.
  const tight = { ...base, salaryAmount: 66000 };
  const free = computeBudgetProposal({ ...tight, overrides: {} });
  assert.ok(free.goalContributionTotal < 12000, 'both goals are cut when nothing is pinned');
  const pinned = computeBudgetProposal({ ...tight, overrides: { 'goal:g1': 8000 } });
  assert.equal(pinned.goalContributions.find((g) => g.goalId === 'g1').amount, 8000);
  assert.ok(pinned.goalContributions.find((g) => g.goalId === 'g2').amount < 4000);
});

test('a typed Liquid Savings amount is kept and the unpinned goals make room for it', () => {
  const tight = { ...base, salaryAmount: 70000 };
  const p = computeBudgetProposal({ ...tight, overrides: { liquid: 9000 } });
  assert.equal(p.liquidSavingsAmount, 9000);
  const available = 70000 - p.fixedCommitmentTotal - p.ccPaymentDue - 9000;
  assert.ok(p.goalContributionTotal <= Math.max(0, available) + 1e-6);
  const roomy = computeBudgetProposal({ ...base, overrides: { liquid: 1000 } });
  assert.equal(roomy.liquidSavingsAmount, 1000);
  assert.equal(roomy.goalContributionTotal, 12000); // nothing to cut
});

test('pinning everything beyond the salary is reported as over-allocated, never hidden', () => {
  const p = compute({ liquid: 150000, 'goal:g1': 8000, 'goal:g2': 4000 });
  assert.ok(p.unresolvedShortfall > 0);
});

test('fieldValues covers every editable figure and round-trips through overrides', () => {
  const p = compute({});
  const values = fieldValues(p);
  assert.ok('salary' in values && 'cc' in values && 'liquid' in values && 'goal:g1' in values && 'squeeze:Groceries' in values);
  // Feeding every value back in as a pin reproduces the same proposal.
  const again = compute(values);
  assert.equal(Math.round(again.liquidSavingsAmount), Math.round(p.liquidSavingsAmount));
  assert.equal(Math.round(again.remainingBalance), Math.round(p.remainingBalance));
});

test('pinsFromEdit pins only what changed, and keeps earlier pins', () => {
  const p = compute({});
  const displayed = fieldValues(p);
  const submitted = Object.fromEntries(Object.entries(displayed).map(([k, v]) => [k, Math.round(v)]));
  assert.equal(JSON.stringify(pinsFromEdit({}, displayed, submitted)), '{}'); // nothing edited
  const pins = pinsFromEdit({ 'goal:g1': 7000 }, displayed, { ...submitted, 'sticky:Rent': 41000 });
  assert.equal(pins['sticky:Rent'], 41000);
  assert.equal(pins['goal:g1'], 7000);
  assert.equal(Object.keys(pins).length, 2);
  // Junk input is ignored rather than pinned.
  assert.equal(Object.keys(pinsFromEdit({}, displayed, { ...submitted, 'sticky:Rent': NaN })).length, 0);
  assert.equal(Object.keys(pinsFromEdit({}, displayed, { ...submitted, 'sticky:Rent': -5 })).length, 0);
});

test('changedFields lists only figures that moved by at least a rupee', () => {
  const a = fieldValues(compute({}));
  const b = fieldValues(compute({ 'sticky:Rent': 45000 }));
  const keys = changedFields(a, b).map((c) => c.key);
  assert.ok(keys.includes('sticky:Rent'));
  assert.ok(!keys.includes('salary'));
  assert.equal(changedFields(a, a).length, 0);
});

test('a confirmed month reopens with exactly what was saved, and edits apply on top of it', () => {
  const confirmedProposal = compute({ 'sticky:Rent': 41000, liquid: 12345 });
  const budgetMonth = {
    salaryAmount: confirmedProposal.salaryAmount,
    allocations: {
      ccPaymentDue: confirmedProposal.ccPaymentDue,
      stickyFixedBudgets: confirmedProposal.stickyFixedBudgets,
      trailingFixedBudgets: confirmedProposal.trailingFixedBudgets,
      squeezeCategoryBudgets: confirmedProposal.squeezeCategoryBudgets,
      floorCategoryBudgets: confirmedProposal.floorCategoryBudgets,
      fixedValueBudgets: confirmedProposal.fixedValueBudgets,
      goalContributions: confirmedProposal.goalContributions,
      liquidSavingsAmount: confirmedProposal.liquidSavingsAmount,
    },
  };
  const saved = allocationValues(budgetMonth, ['g1', 'g2']);
  const pins = pinsDifferingFrom(saved, fieldValues(compute({})));
  assert.equal(pins['sticky:Rent'], 41000);
  assert.equal(pins.liquid, 12345);
  assert.ok(!('squeeze:Groceries' in pins), 'figures equal to the calculation are not pinned');
  const reopened = compute(pins);
  assert.equal(Math.round(reopened.liquidSavingsAmount), 12345);
  assert.equal(reopened.stickyFixedBudgets.Rent, 41000);
  // Now edit one more figure.
  const edited = compute({ ...pins, 'squeeze:Groceries': 18000 });
  assert.equal(edited.squeezeCategoryBudgets.Groceries, 18000);
  assert.equal(edited.liquidSavingsAmount, 12345); // still the typed amount
});

test('goals deleted after confirming are not brought back by an edit', () => {
  const p = compute({});
  const bm = {
    salaryAmount: p.salaryAmount,
    allocations: {
      ccPaymentDue: 0,
      goalContributions: [{ goalId: 'g1', amount: 8000 }, { goalId: 'gone', amount: 500 }],
      liquidSavingsAmount: 1,
    },
  };
  const v = allocationValues(bm, ['g1', 'g2']);
  assert.ok('goal:g1' in v);
  assert.ok(!('goal:gone' in v));
});

test('field labels read naturally', () => {
  assert.equal(fieldLabel('sticky:Rent'), 'Rent');
  assert.equal(fieldLabel('cc'), 'Credit Card Payment Due');
  assert.equal(fieldLabel('goal:g1', () => 'Holiday'), 'Goal: Holiday');
  assert.equal(fieldLabel('liquid'), 'Liquid Savings');
});

console.log(`\nbudgetedit: ${passed} passed, ${failed} failed`);
window.__budgetEditTestResults = { passed, failed };
