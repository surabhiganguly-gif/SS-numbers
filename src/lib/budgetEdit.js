// Manual editing of a month's budget. Every figure in a proposal has a key; the values the user
// has typed in are "pins" (see computeBudgetProposal's `overrides`). Pure functions only.

const r = (n) => Math.round(Number(n) || 0);

// Every editable figure of a proposal, as { key: amount }.
export function fieldValues(p) {
  const out = { salary: p.salaryAmount, cc: p.ccPaymentDue };
  for (const [cat, v] of Object.entries(p.stickyFixedBudgets)) out[`sticky:${cat}`] = v;
  for (const [cat, v] of Object.entries(p.trailingFixedBudgets)) out[`trailing:${cat}`] = v;
  for (const [cat, v] of Object.entries(p.squeezeCategoryBudgets)) out[`squeeze:${cat}`] = v;
  for (const [cat, v] of Object.entries(p.floorCategoryBudgets)) out[`floor:${cat}`] = v;
  for (const [cat, v] of Object.entries(p.fixedValueBudgets)) out[`fixedValue:${cat}`] = v;
  for (const g of p.goalContributions) out[`goal:${g.goalId}`] = g.amount;
  out.liquid = p.liquidSavingsAmount;
  return out;
}

// The same map, read from a confirmed month's saved allocations. Goals that have since been
// deleted are left out so they can't come back through an edit.
export function allocationValues(budgetMonth, existingGoalIds) {
  const a = budgetMonth.allocations;
  const out = { salary: budgetMonth.salaryAmount, cc: a.ccPaymentDue };
  for (const [cat, v] of Object.entries(a.stickyFixedBudgets || {})) out[`sticky:${cat}`] = v;
  for (const [cat, v] of Object.entries(a.trailingFixedBudgets || {})) out[`trailing:${cat}`] = v;
  for (const [cat, v] of Object.entries(a.squeezeCategoryBudgets || {})) out[`squeeze:${cat}`] = v;
  for (const [cat, v] of Object.entries(a.floorCategoryBudgets || {})) out[`floor:${cat}`] = v;
  for (const [cat, v] of Object.entries(a.fixedValueBudgets || {})) out[`fixedValue:${cat}`] = v;
  for (const g of a.goalContributions || []) {
    if (existingGoalIds.includes(g.goalId)) out[`goal:${g.goalId}`] = g.amount;
  }
  out.liquid = a.liquidSavingsAmount;
  return out;
}

// Which of `values` differ from what the app would calculate on its own (to the rupee)?
// Used to reopen a confirmed month for editing without losing anything that was typed in earlier.
export function pinsDifferingFrom(values, autoValues) {
  const pins = {};
  for (const [key, v] of Object.entries(values)) {
    if (!(key in autoValues) || r(v) !== r(autoValues[key])) pins[key] = v;
  }
  return pins;
}

// After the user edits the form: anything whose input no longer matches what the form was showing
// becomes a pin (or replaces its old pin). Untouched fields keep their previous pin, or stay automatic.
export function pinsFromEdit(prevPins, displayed, submitted) {
  const pins = { ...prevPins };
  for (const [key, v] of Object.entries(submitted)) {
    if (!Number.isFinite(v) || v < 0) continue;
    if (r(v) !== r(displayed[key])) pins[key] = v;
  }
  return pins;
}

// The figures that differ between two proposals, to the rupee.
export function changedFields(beforeValues, afterValues) {
  const changes = [];
  for (const key of Object.keys(afterValues)) {
    if (!(key in beforeValues)) continue;
    if (r(beforeValues[key]) !== r(afterValues[key])) changes.push({ key, before: beforeValues[key], after: afterValues[key] });
  }
  return changes;
}

// Human label for a field key. `goalName(id)` resolves goal names.
export function fieldLabel(key, goalName = (id) => id) {
  if (key === 'salary') return 'Salary';
  if (key === 'cc') return 'Credit Card Payment Due';
  if (key === 'liquid') return 'Liquid Savings';
  const [kind, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  return kind === 'goal' ? `Goal: ${goalName(rest)}` : rest;
}
