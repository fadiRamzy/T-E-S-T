/**
 * «إضافة موظف» in the monthly evaluation grid: the new row must be brought into
 * view (its page selected, scrolled to) with its first editable field focused.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MonthlyPage } from '../src/apps/evaluation/ui/MonthlyPage';
import { addMonthRecord, blankRecord, emptyModel } from '../src/apps/evaluation/domain/model';
import { saveModel } from '../src/apps/evaluation/db/db';
import { init, useStore } from '../src/apps/evaluation/ui/store';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function Host() {
  const model = useStore((s) => s.model);
  return model ? <MonthlyPage model={model} /> : null;
}

const scrolled: Element[] = [];
beforeAll(async () => {
  Element.prototype.scrollIntoView = function () { scrolled.push(this as Element); };
  let model = emptyModel();
  for (let i = 1; i <= 30; i++) model = addMonthRecord(model, { ...blankRecord(1, 0), code: i, name: `موظف ${i}` });
  await saveModel(model);
  await init();
});
afterEach(() => cleanup());

test('adding a month row jumps to its page, scrolls to it and focuses its first field', async () => {
  const { container } = render(<Host />);
  // 30 records, 25 per page → first page does not contain the 30th
  expect(container.querySelectorAll('tbody.rec').length).toBe(25);

  fireEvent.click(screen.getByText(/إضافة موظف لشهر/));
  fireEvent.click(screen.getByText('موظف جديد'));
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('.modal .form input'));
  fireEvent.change(inputs[0], { target: { value: '999' } }); // الكود
  fireEvent.change(inputs[1], { target: { value: 'موظف جديد اختبار' } }); // الاسم
  fireEvent.click(screen.getByText('إضافة', { selector: '.actions .btn.primary' }));

  await waitFor(() => {
    const added = Array.from(container.querySelectorAll<HTMLElement>('tbody.rec')).find((t) => t.textContent?.includes('موظف جديد اختبار'));
    expect(added).toBeTruthy();
    expect(scrolled).toContain(added);
    expect(document.activeElement).toBe(added!.querySelector('input.cellin'));
  });
  expect(document.querySelector('.modal')).toBeNull();
});
