import { dueLabel } from './LeadQueue';

const NOW = new Date(2026, 10, 26, 10, 0).getTime();

test('callback due labels', () => {
  expect(dueLabel(new Date(NOW - 12 * 60000), NOW)).toEqual({ text: 'Overdue 12m', overdue: true });
  expect(dueLabel(new Date(NOW - 3 * 3600000), NOW)).toEqual({ text: 'Overdue 3h', overdue: true });
  expect(dueLabel(new Date(NOW + 8 * 60000), NOW)).toEqual({ text: 'in 8m', overdue: false });
  expect(dueLabel(new Date(2026, 10, 26, 16, 30), NOW).overdue).toBe(false);
  expect(dueLabel(new Date(2026, 10, 28, 9, 0), NOW).text).toMatch(/28/);
});

test('an agent with no rows of their own sees only "No assigned rows."', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const LeadQueue = require('./LeadQueue').default;
  const html = renderToStaticMarkup(React.createElement(LeadQueue, { open: true, embedded: true, leads: [], ownLeadsOnly: true, onClose() {} }));
  expect(html).toContain('No assigned rows.');
  expect(html).not.toContain('uncalled');
  expect(html).not.toContain('lead-queue-filters');
});
