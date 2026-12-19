import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeIssue, adfToText, toText, toAdfComment } from '../src/analysis.js';

const NOW = new Date('2026-12-16T12:00:00Z').getTime();
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();
const status = (name, key = 'indeterminate') => ({ name, statusCategory: { key } });
const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

test('healthy issue is Clear', () => {
  const a = analyzeIssue({ key: 'S-1', fields: { summary: 'ok', status: status('In Progress'), assignee: { displayName: 'Ana' }, updated: daysAgo(1), issuelinks: [] } }, { now: NOW });
  assert.equal(a.level.label, 'Clear');
  assert.equal(a.score, 0);
});

test('open blocker makes issue Blocked and names owner', () => {
  const issue = { key: 'S-2', fields: {
    summary: 'pay', status: status('In Progress'), assignee: { displayName: 'Ana' }, updated: daysAgo(1),
    issuelinks: [
      { type: { name: 'Blocks', inward: 'is blocked by' }, inwardIssue: { key: 'S-9', fields: { summary: 'API', status: status('To Do', 'new') } } },
      { type: { name: 'Blocks', inward: 'is blocked by' }, inwardIssue: { key: 'S-8', fields: { summary: 'done one', status: status('Done', 'done') } } },
      { type: { name: 'Blocks', inward: 'is blocked by' }, outwardIssue: { key: 'S-7', fields: { summary: 'we block it', status: status('To Do', 'new') } } },
    ] } };
  const a = analyzeIssue(issue, { now: NOW, blockerDetails: { 'S-9': { assignee: 'Raj' } } });
  assert.equal(a.level.label, 'Blocked');
  assert.equal(a.blockers.length, 1);
  assert.match(a.suggestions[0], /Raj/);
});

test('stale, unassigned, overdue and unanswered question all count', () => {
  const a = analyzeIssue({ key: 'S-3', fields: {
    summary: 'x', status: status('In Review'), assignee: null, updated: daysAgo(10), duedate: '2026-12-10',
    comment: { comments: [{ author: { displayName: 'Lee' }, created: daysAgo(3), body: adf('Can we ship without the migration?') }] },
  } }, { now: NOW });
  const types = a.signals.map((s) => s.type).sort();
  assert.deepEqual(types, ['overdue', 'question', 'stale', 'unassigned']);
  assert.equal(a.score, 70);
  assert.equal(a.level.label, 'Blocked');
  assert.ok(toText(a).includes('Health: Blocked'));
  assert.equal(toAdfComment(a).type, 'doc');
});

test('done issue short-circuits', () => {
  const a = analyzeIssue({ key: 'S-4', fields: { summary: 'd', status: status('Done', 'done'), assignee: null, updated: daysAgo(30) } }, { now: NOW });
  assert.equal(a.score, 0);
  assert.equal(a.done, true);
});

test('adfToText handles mentions', () => {
  assert.equal(adfToText({ type: 'paragraph', content: [{ type: 'mention', attrs: { text: '@Ana' } }, { type: 'text', text: ' hi?' }] }).trim(), '@Ana hi?');
});

test('summarizeProject counts levels and ranks reasons', async () => {
  const { summarizeProject } = await import('../src/analysis.js');
  const mk = (label, types) => ({ level: { label }, signals: types.map((type) => ({ type })) });
  const s = summarizeProject([
    mk('Blocked', ['blocker', 'stale']),
    mk('At risk', ['stale']),
    mk('At risk', ['unassigned', 'stale', 'stale']),
  ]);
  assert.equal(s.blocked, 1);
  assert.equal(s.atRisk, 2);
  assert.equal(s.topReasons[0].type, 'stale');
  assert.equal(s.topReasons[0].count, 3);
});

test('ML prediction is attached and a High risk lifts a Clear issue to At risk', async () => {
  const { analyzeIssue: analyze, toText: text } = await import('../src/analysis.js');
  const predict = () => ({ probability: 0.72, percent: 72, level: 'High', drivers: ['Description length'] });
  const a = analyze({ key: 'S-9', fields: { summary: 'x', status: status('To Do', 'new'), assignee: { displayName: 'Ana' }, updated: daysAgo(1) } }, { now: NOW, predict });
  assert.equal(a.ml.percent, 72);
  assert.equal(a.level.label, 'At risk');
  assert.match(text(a), /ML stuck risk: 72% \(High\)/);
  const low = analyze({ key: 'S-10', fields: { summary: 'x', status: status('To Do', 'new'), assignee: { displayName: 'Ana' }, updated: daysAgo(1) } },
    { now: NOW, predict: () => ({ probability: 0.1, percent: 10, level: 'Low', drivers: [] }) });
  assert.equal(low.level.label, 'Clear');
});
