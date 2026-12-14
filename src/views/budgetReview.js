import { list, addEntity, updateEntity } from '../state/store.js';
import { formatCurrency, monthKey, addMonths } from '../lib/format.js';
import { SQUEEZE_CATEGORIES } from '../lib/categories.js';
import {
  computeBudgetProposal,
  computeRequiredMonthlyContribution,
  goalStatus,
  initialSqueezeState,
  advanceSqueezeState,
  detectSalaryChange,
} from '../lib/budgeting.js';
import { reworkBudgetMonth } from '../lib/budgetMonthOps.js';
import {
  fieldValues,
  allocationValues,
  pinsDifferingFrom,
  pinsFromEdit,
  changedFields,
  fieldLabel,
} from '../lib/budgetEdit.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function loadCommitments() {
  const versions = list('fixedCommitmentVersion');
  return list('fixedCommitment').map((c) => ({
    name: c.name,
    versions: versions.filter((v) => v.commitmentId === c.id),
  }));
}

function loadGoalsWithRequired(atMonthKey) {
  return list('goal').map((g) => ({
    ...g,
    requiredMonthlyContribution: g.requiredMonthlyContribution ?? computeRequiredMonthlyContribution(g, atMonthKey),
  }));
}

function getSqueezeSettings() {
  return list('settings').find((s) => s.key === 'squeezeState');
}

async function saveSqueezeSettings(squeezeState) {
  const existing = getSqueezeSettings();
  if (existing) return updateEntity('settings', existing.id, squeezeState);
  return addEntity('settings', { key: 'squeezeState', ...squeezeState });
}

function salaryTransactionsSorted() {
  return list('transaction')
    .filter((t) => t.category === 'Salary')
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

const SHORTFALL_LABELS = {
  none: '',
  'liquid-trimmed': 'Liquid Savings was trimmed by 5 percentage points to make this month fit.',
  'goals-cut': 'Liquid Savings was trimmed and goal contributions were cut to make this month fit.',
  'liquid-zeroed': 'Liquid Savings dropped to zero and goal contributions were cut by 50% to make this month fit.',
  'goals-reduced-further': 'Liquid Savings is zero and goal contributions were cut further to make this month fit.',
};
const SHORTFALL_LABEL_LIQUID_SET =
  'Goal contributions you did not set yourself were reduced to fit the Liquid Savings amount you entered.';

const money = (n) => formatCurrency(Math.round(n));
const rupees = (n) => String(Math.round(Number(n) || 0));

export function render(container) {
  const salaryTxs = salaryTransactionsSorted();
  if (salaryTxs.length === 0) {
    container.innerHTML = `<h1>Budget Review</h1><div class="empty-state">Log a Salary transaction to trigger a budget review.</div>`;
    return;
  }
  const latestSalary = salaryTxs[salaryTxs.length - 1];
  const prevSalary = salaryTxs.length > 1 ? salaryTxs[salaryTxs.length - 2] : null;
  const atMonthKey = monthKey(latestSalary.date);

  const commitments = loadCommitments();
  const goals = loadGoalsWithRequired(atMonthKey);
  const transactions = list('transaction');
  const ccInstallmentPlans = list('ccInstallmentPlan');
  const goalName = (id) => goals.find((g) => g.id === id)?.name ?? 'Deleted goal';

  const salaryChange = detectSalaryChange(prevSalary?.amount, latestSalary.amount);

  const prevMonthKey = addMonths(atMonthKey, -1);
  const prevBudgetMonth = list('budgetMonth').find((b) => b.monthKey === prevMonthKey && b.confirmed);
  let hitSavingsTargetThisMonth = false;
  if (prevBudgetMonth) {
    const actualLiquid = transactions
      .filter((t) => t.kind === 'savingsContribution' && t.category === 'Liquid Savings' && monthKey(t.date) === prevMonthKey)
      .reduce((s, t) => s + t.amount, 0);
    hitSavingsTargetThisMonth = actualLiquid >= prevBudgetMonth.allocations.liquidSavingsAmount;
  }
  const anyGoalUnderfunded = goals.some((g) => goalStatus(g, transactions, atMonthKey).underfunded);
  const prevSqueezeState = getSqueezeSettings() || initialSqueezeState();
  const nextSqueezeState = advanceSqueezeState(prevSqueezeState, { anyGoalUnderfunded, hitSavingsTargetThisMonth });

  const existingBudgetMonth = list('budgetMonth').find((b) => b.monthKey === atMonthKey);
  const confirmedMonth = existingBudgetMonth?.confirmed ? existingBudgetMonth : null;

  // A confirmed month keeps the salary and squeeze level it was confirmed with; a new one uses today's.
  const salaryForCalc = confirmedMonth ? confirmedMonth.salaryAmount : latestSalary.amount;
  const squeezeForCalc = confirmedMonth ? { squeezePct: confirmedMonth.squeezePct } : nextSqueezeState;
  const compute = (overrides) =>
    computeBudgetProposal({
      salaryAmount: salaryForCalc,
      atMonthKey,
      transactions,
      commitments,
      ccInstallmentPlans,
      goals,
      squeezeState: squeezeForCalc,
      overrides,
    });

  // `auto` = what the app works out by itself. `before` = what the user is starting from
  // (the same thing for a new month, the saved budget for a confirmed one).
  const auto = compute({});
  let before;
  let pins; // figures typed in by hand, keyed as in budgetEdit.js
  if (confirmedMonth) {
    const saved = allocationValues(confirmedMonth, goals.map((g) => g.id));
    before = compute(saved);
    pins = pinsDifferingFrom(saved, fieldValues(auto));
  } else {
    before = auto;
    pins = {};
  }
  let proposal = confirmedMonth ? compute(pins) : auto;

  // ---------------------------------------------------------------- screens

  function showConfirmed() {
    container.innerHTML = `
      <h1>Budget Review — ${esc(atMonthKey)}</h1>
      <div class="card">
        This month's budget is confirmed. You can change any figure and review the recalculated budget before saving it.
        <div class="actions">
          <button id="edit-btn" class="primary">Edit this budget</button>
          <button id="rework-btn" class="danger">Delete &amp; rework from scratch</button>
        </div>
      </div>
      ${summaryHtml(before, {})}
    `;
    container.querySelector('#edit-btn').addEventListener('click', () => {
      proposal = compute(pins);
      showEditor();
    });
    container.querySelector('#rework-btn').addEventListener('click', async () => {
      await reworkBudgetMonth(existingBudgetMonth);
      render(container);
    });
  }

  function summaryHtml(p, shownPins) {
    const pinned = (k) => shownPins[k] !== undefined;
    const r = (label, amount, key, hint) =>
      `<div class="row"><span>${esc(label)}${hint ? ` <span class="hint">${hint}</span>` : ''}${
        pinned(key) ? ' <span class="pill">edited</span>' : ''
      }</span><span>${money(amount)}</span></div>`;
    const shortfallMsg =
      p.shortfallStage === 'none'
        ? ''
        : shownPins.liquid !== undefined
        ? SHORTFALL_LABEL_LIQUID_SET
        : SHORTFALL_LABELS[p.shortfallStage];
    return `
      <h2>Fixed (last month unless updated)</h2>
      <div class="card">
        ${Object.entries(p.stickyFixedBudgets).map(([cat, amt]) => r(cat, amt, `sticky:${cat}`)).join('')}
      </div>

      <h2>Fixed (3-month average)</h2>
      <div class="card">
        ${Object.entries(p.trailingFixedBudgets).map(([cat, amt]) => r(cat, amt, `trailing:${cat}`)).join('')}
      </div>

      <div class="card">
        ${r('Salary', p.salaryAmount, 'salary')}
        <div class="row"><span>Fixed Commitments total</span><span>${money(p.fixedCommitmentTotal)}</span></div>
        ${r('Credit Card Payment Due', p.ccPaymentDue, 'cc')}
        <div class="row"><strong>Remaining balance</strong><strong>${money(p.remainingBalance)}</strong></div>
      </div>

      <h2>Squeeze categories (${p.squeezePct}% of trailing average)</h2>
      <div class="card">
        ${SQUEEZE_CATEGORIES.map((cat) => r(cat, p.squeezeCategoryBudgets[cat], `squeeze:${cat}`)).join('')}
      </div>

      <h2>Other variable categories</h2>
      <div class="card">
        ${Object.entries(p.floorCategoryBudgets).map(([cat, amt]) => r(cat, amt, `floor:${cat}`, '(trailing avg)')).join('')}
        ${Object.entries(p.fixedValueBudgets).map(([cat, amt]) => r(cat, amt, `fixedValue:${cat}`, '(fixed)')).join('')}
      </div>

      <h2>Goal contributions</h2>
      <div class="card">
        ${
          p.goalContributions.map((gc) => r(goalName(gc.goalId), gc.amount, `goal:${gc.goalId}`)).join('') ||
          '<div class="hint">No active goals.</div>'
        }
      </div>

      <h2>Liquid savings (${(p.liquidSavingsPct * 100).toFixed(0)}%)</h2>
      <div class="card">${r('Liquid Savings', p.liquidSavingsAmount, 'liquid')}</div>

      ${shortfallMsg ? `<div class="card pill warning" style="display:block">${esc(shortfallMsg)}</div>` : ''}
      ${
        p.unresolvedShortfall > 0
          ? `<div class="card pill danger" style="display:block">Over-allocated by ${money(
              p.unresolvedShortfall
            )} — fixed costs, goals and Liquid Savings together come to more than this month's salary.</div>`
          : ''
      }
    `;
  }

  // What changed, figure by figure, between where the user started and this proposal.
  function changesHtml() {
    const changes = changedFields(fieldValues(before), fieldValues(proposal));
    const totals = [
      ['Remaining balance', before.remainingBalance, proposal.remainingBalance],
      ['Goal contributions total', before.goalContributionTotal, proposal.goalContributionTotal],
      ['Liquid Savings', before.liquidSavingsAmount, proposal.liquidSavingsAmount],
    ].filter(([label, a, b]) => Math.round(a) !== Math.round(b) && !(label === 'Liquid Savings' && changes.some((c) => c.key === 'liquid')));
    if (changes.length === 0 && totals.length === 0) {
      return `<div class="card"><div class="hint">No changes from ${confirmedMonth ? 'the saved budget' : 'the calculated budget'}.</div></div>`;
    }
    const line = (label, a, b, manual) =>
      `<div class="row"><span>${esc(label)}${manual ? ' <span class="pill">edited</span>' : ''}</span><span>${money(a)} → <strong>${money(b)}</strong></span></div>`;
    return `
      <h2>What changes</h2>
      <div class="card">
        ${changes.map((c) => line(fieldLabel(c.key, goalName), c.before, c.after, pins[c.key] !== undefined)).join('')}
        ${
          totals.length
            ? `<div class="hint" style="margin-top:.5rem">Recalculated from your edits</div>` +
              totals.map(([label, a, b]) => line(label, a, b, false)).join('')
            : ''
        }
      </div>`;
  }

  function showProposal() {
    const edited = Object.keys(pins).length > 0;
    const dirty = changedFields(fieldValues(before), fieldValues(proposal)).length > 0;
    container.innerHTML = `
      <h1>Budget Review — ${esc(atMonthKey)}</h1>
      <div class="hint">${
        confirmedMonth
          ? 'Proposed changes to your confirmed budget — nothing is saved until you accept.'
          : edited
          ? 'Your edits, recalculated — nothing is saved until you confirm.'
          : 'Proposed budget — nothing is saved until you confirm.'
      }</div>
      ${
        salaryChange.changed && !confirmedMonth
          ? `<div class="card pill ${salaryChange.direction === 'increase' ? 'success' : 'warning'}" style="display:block">
              Salary ${salaryChange.direction === 'increase' ? 'increased' : 'decreased'} by ${Math.abs(salaryChange.pctChange * 100).toFixed(1)}% vs last time — review budgets/goals below before confirming.
            </div>`
          : ''
      }
      ${edited || confirmedMonth ? changesHtml() : ''}
      <div class="actions" style="margin:12px 0">
        <button id="accept-btn" class="primary" ${confirmedMonth && !dirty ? 'disabled' : ''}>${
          confirmedMonth ? 'Accept &amp; save changes' : "Confirm this month's budget"
        }</button>
        <button id="edit-btn">${edited ? 'Edit more' : 'Edit values'}</button>
        ${
          confirmedMonth
            ? '<button id="discard-btn">Discard changes</button>'
            : edited
            ? '<button id="reset-btn">Reset to calculated</button>'
            : ''
        }
      </div>
      <div class="hint error" id="accept-error"></div>
      ${summaryHtml(proposal, pins)}
    `;

    container.querySelector('#edit-btn').addEventListener('click', showEditor);
    container.querySelector('#reset-btn')?.addEventListener('click', () => {
      pins = {};
      proposal = auto;
      showProposal();
    });
    container.querySelector('#discard-btn')?.addEventListener('click', () => {
      pins = pinsDifferingFrom(allocationValues(confirmedMonth, goals.map((g) => g.id)), fieldValues(auto));
      proposal = compute(pins);
      showConfirmed();
    });
    container.querySelector('#accept-btn').addEventListener('click', async () => {
      try {
        await accept();
      } catch (err) {
        container.querySelector('#accept-error').textContent = `Couldn't save: ${err.message}`;
      }
    });
  }

  function editorRow(key, label, hint) {
    const isPinned = pins[key] !== undefined;
    const calculated = fieldValues(auto)[key];
    return `
      <label>${esc(label)}${isPinned ? ' <span class="pill">edited</span>' : ''}${hint ? ` <span class="hint">${hint}</span>` : ''}
        <input type="number" name="${esc(key)}" value="${rupees(fieldValues(proposal)[key])}" min="0" step="1" required />
      </label>
      ${
        isPinned && calculated !== undefined
          ? `<div class="hint">Calculated: ${money(calculated)} <button type="button" class="use-calc" data-key="${esc(key)}">Use calculated</button></div>`
          : ''
      }`;
  }

  function showEditor() {
    const p = proposal;
    const rows = (entries, prefix, hint) => entries.map(([cat]) => editorRow(`${prefix}:${cat}`, cat, hint)).join('');
    container.innerHTML = `
      <h1>Edit Budget — ${esc(atMonthKey)}</h1>
      <p class="hint">Change any figure. When you tap <strong>Recalculate</strong> the app works out what follows from your edits — remaining balance, Liquid Savings and any goal cuts — and shows you the result to accept. Figures you don't touch keep following the rules.</p>
      <form id="edit-form">
        <h2>Salary &amp; card</h2>
        <div class="card">
          ${editorRow('salary', 'Salary used for this budget')}
          ${editorRow('cc', 'Credit Card Payment Due')}
        </div>
        <h2>Fixed (last month unless updated)</h2>
        <div class="card">${rows(Object.entries(p.stickyFixedBudgets), 'sticky')}</div>
        <h2>Fixed (3-month average)</h2>
        <div class="card">${rows(Object.entries(p.trailingFixedBudgets), 'trailing')}</div>
        <h2>Squeeze categories</h2>
        <div class="card">${rows(Object.entries(p.squeezeCategoryBudgets), 'squeeze')}</div>
        <h2>Other variable categories</h2>
        <div class="card">
          ${rows(Object.entries(p.floorCategoryBudgets), 'floor', '(trailing avg)')}
          ${rows(Object.entries(p.fixedValueBudgets), 'fixedValue', '(fixed)')}
        </div>
        <h2>Goal contributions</h2>
        <div class="card">
          ${p.goalContributions.map((gc) => editorRow(`goal:${gc.goalId}`, goalName(gc.goalId))).join('') || '<div class="hint">No active goals.</div>'}
        </div>
        <h2>Liquid savings</h2>
        <div class="card">${editorRow('liquid', 'Liquid Savings')}</div>
        <div class="actions" style="margin-top:12px">
          <button type="submit" class="primary">Recalculate</button>
          <button type="button" id="cancel-btn">Back without recalculating</button>
        </div>
      </form>
    `;

    const form = container.querySelector('#edit-form');
    const readSubmitted = () => {
      const fd = new FormData(form);
      const out = {};
      for (const [key, value] of fd.entries()) out[key] = Number(value);
      return out;
    };

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      pins = pinsFromEdit(pins, fieldValues(proposal), readSubmitted());
      proposal = compute(pins);
      showProposal();
    });
    form.querySelector('#cancel-btn').addEventListener('click', () => (confirmedMonth && Object.keys(pins).length === 0 ? showConfirmed() : showProposal()));
    form.querySelectorAll('.use-calc').forEach((btn) =>
      btn.addEventListener('click', () => {
        // Keep whatever else was typed, drop just this pin, and show the editor again.
        const next = pinsFromEdit(pins, fieldValues(proposal), readSubmitted());
        delete next[btn.dataset.key];
        pins = next;
        proposal = compute(pins);
        showEditor();
      })
    );
  }

  // ------------------------------------------------------------------ saving

  const allocationsOf = (p) => ({
    fixedCommitmentTotal: p.fixedCommitmentTotal,
    stickyFixedBudgets: p.stickyFixedBudgets,
    trailingFixedBudgets: p.trailingFixedBudgets,
    ccPaymentDue: p.ccPaymentDue,
    squeezeCategoryBudgets: p.squeezeCategoryBudgets,
    floorCategoryBudgets: p.floorCategoryBudgets,
    fixedValueBudgets: p.fixedValueBudgets,
    goalContributions: p.goalContributions.map(({ goalId, amount }) => ({ goalId, amount })),
    liquidSavingsAmount: p.liquidSavingsAmount,
  });

  async function accept() {
    const allocations = allocationsOf(proposal);
    const editedKeys = Object.keys(pins);

    if (confirmedMonth) {
      // Editing a confirmed month never advances the squeeze state a second time.
      await updateEntity('budgetMonth', confirmedMonth.id, {
        salaryAmount: proposal.salaryAmount,
        allocations,
        manuallyEdited: editedKeys.length > 0,
        editedKeys,
      });
      window.location.hash = '/budget';
      return;
    }

    await saveSqueezeSettings(nextSqueezeState);
    const fields = {
      salaryAmount: proposal.salaryAmount,
      allocations,
      squeezePct: nextSqueezeState.squeezePct,
      squeezeStateBefore: prevSqueezeState,
      manuallyEdited: editedKeys.length > 0,
      editedKeys,
      confirmed: true,
    };
    if (existingBudgetMonth) await updateEntity('budgetMonth', existingBudgetMonth.id, fields);
    else await addEntity('budgetMonth', { monthKey: atMonthKey, ...fields });
    window.location.hash = '/';
  }

  if (confirmedMonth) showConfirmed();
  else showProposal();
}
