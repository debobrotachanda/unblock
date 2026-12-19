// Pure scoring logic: no Forge imports, so it can be unit tested with plain Node.

export const ISSUE_FIELDS = [
  'summary', 'status', 'assignee', 'issuelinks', 'updated', 'created',
  'duedate', 'priority', 'comment', 'issuetype', 'project', 'description',
];

const DAY = 24 * 60 * 60 * 1000;

export const LEVELS = {
  BLOCKED: { label: 'Blocked', appearance: 'removed' },
  AT_RISK: { label: 'At risk', appearance: 'moved' },
  CLEAR: { label: 'Clear', appearance: 'success' },
};

/** Flatten Atlassian Document Format (or a plain string) into text. */
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  if (node.type === 'text') return node.text || '';
  if (node.type === 'mention') return node.attrs?.text || '@someone';
  if (node.type === 'hardBreak') return '\n';
  const inner = adfToText(node.content);
  // Code blocks keep Jira wiki markup, the format the ML model was trained on.
  if (node.type === 'codeBlock') return `{code}\n${inner}\n{code}\n`;
  return ['paragraph', 'heading', 'listItem', 'blockquote'].includes(node.type)
    ? `${inner}\n`
    : inner;
}

const isDone = (status) => status?.statusCategory?.key === 'done';
const daysBetween = (from, to) => Math.floor((to - new Date(from).getTime()) / DAY);

/** Links on this issue that say "is blocked by" an issue that is not done. */
export function openBlockers(fields) {
  return (fields.issuelinks || [])
    .filter((link) => {
      const inward = (link.type?.inward || '').toLowerCase();
      return link.inwardIssue && (link.type?.name === 'Blocks' || inward.includes('blocked by'));
    })
    .map((link) => link.inwardIssue)
    .filter((blocker) => !isDone(blocker.fields?.status))
    .map((blocker) => ({
      key: blocker.key,
      summary: blocker.fields?.summary || '',
      status: blocker.fields?.status?.name || 'Unknown',
    }));
}

/** The latest comment, if it asks a question and has waited at least a day. */
export function unansweredQuestion(fields, now) {
  const comments = fields.comment?.comments || [];
  if (!comments.length) return null;
  const last = comments[comments.length - 1];
  const text = adfToText(last.body).trim();
  const waitedDays = daysBetween(last.created, now);
  if (!text.includes('?') || waitedDays < 1) return null;
  return {
    author: last.author?.displayName || 'Someone',
    excerpt: text.length > 140 ? `${text.slice(0, 137)}...` : text,
    waitedDays,
  };
}

/**
 * Score one issue. Higher = more stuck.
 * blockerDetails optionally maps blocker key -> { assignee } for richer suggestions.
 */
export function analyzeIssue(issue, { now = Date.now(), blockerDetails = {}, predict } = {}) {
  const f = issue.fields || {};
  const ml = predict && !isDone(f.status)
    ? predict({ summary: f.summary || '', description: adfToText(f.description), priority: f.priority?.name || '' })
    : null;
  const signals = [];
  const suggestions = [];
  let score = 0;

  if (isDone(f.status)) {
    return {
      key: issue.key, summary: f.summary || '', status: f.status?.name || '',
      score: 0, level: LEVELS.CLEAR, done: true,
      signals: [], suggestions: ['This issue is done. Nothing is blocking it.'],
    };
  }

  const blockers = openBlockers(f);
  blockers.forEach((b, i) => {
    if (i < 2) score += 40;
    const owner = blockerDetails[b.key]?.assignee;
    signals.push({ type: 'blocker', text: `Blocked by ${b.key} "${b.summary}" (${b.status})` });
    suggestions.push(owner
      ? `Ask ${owner} for an ETA on ${b.key}, or agree on a workaround.`
      : `${b.key} has no assignee. Find an owner for it first.`);
  });

  if (!f.assignee) {
    score += 15;
    signals.push({ type: 'unassigned', text: 'No one is assigned' });
    suggestions.push('Assign an owner so someone is accountable for moving it.');
  }

  const idle = f.updated ? daysBetween(f.updated, now) : 0;
  if (idle >= 7) {
    score += 20;
    signals.push({ type: 'stale', text: `No updates for ${idle} days` });
    suggestions.push('Check in with the assignee. If it is no longer a priority, move it back to the backlog.');
  } else if (idle >= 3) {
    score += 10;
    signals.push({ type: 'stale', text: `No updates for ${idle} days` });
    suggestions.push('Ask for a quick status update before it goes stale.');
  }

  if (f.duedate) {
    const overdue = daysBetween(`${f.duedate}T23:59:59Z`, now);
    if (overdue >= 1) {
      score += 20;
      signals.push({ type: 'overdue', text: `Overdue by ${overdue} day${overdue === 1 ? '' : 's'} (due ${f.duedate})` });
      suggestions.push('Agree on a new due date or cut scope, and tell stakeholders.');
    }
  }

  const question = unansweredQuestion(f, now);
  if (question) {
    score += 15;
    signals.push({
      type: 'question',
      text: `Question from ${question.author} unanswered for ${question.waitedDays} day${question.waitedDays === 1 ? '' : 's'}: "${question.excerpt}"`,
    });
    suggestions.push(`Answer ${question.author}'s question in the comments.`);
  }

  if (ml && ml.level === 'High') {
    signals.push({ type: 'predicted', text: `ML model gives this issue a ${ml.percent}% chance of getting stuck` });
    suggestions.push('Similar issues often stall. Agree on scope and an owner now, or split it into smaller pieces.');
  }

  score = Math.min(score, 100);
  let level = score >= 40 ? LEVELS.BLOCKED : score >= 15 ? LEVELS.AT_RISK : LEVELS.CLEAR;
  if (level === LEVELS.CLEAR && ml && ml.level === 'High') level = LEVELS.AT_RISK;
  if (!signals.length) suggestions.push('Nothing is blocking this issue. Keep going.');

  return {
    key: issue.key,
    summary: f.summary || '',
    status: f.status?.name || '',
    assignee: f.assignee?.displayName || null,
    score, level, done: false, blockers, signals, suggestions, ml,
  };
}

/** Plain-text summary for agents and MCP clients. */
export function toText(a) {
  const lines = [`${a.key}: ${a.summary}`, `Status: ${a.status}. Health: ${a.level.label} (blocker score ${a.score}/100).`];
  if (a.ml) {
    const why = a.ml.drivers.length ? ` Main drivers: ${a.ml.drivers.join('; ')}.` : '';
    lines.push(`ML stuck risk: ${a.ml.percent}% (${a.ml.level}), from an XGBoost model trained on 28,835 Apache Jira issues.${why}`);
  }
  if (a.signals.length) {
    lines.push('Signals:', ...a.signals.map((s) => `- ${s.text}`));
  }
  lines.push('Suggested next steps:', ...a.suggestions.map((s) => `- ${s}`));
  return lines.join('\n');
}

/** ADF comment body for posting a summary back to the issue. */
export function toAdfComment(a) {
  const para = (text, marks) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] });
  const bullets = (items) => ({
    type: 'bulletList',
    content: items.map((text) => ({ type: 'listItem', content: [para(text)] })),
  });
  const content = [
    para(`Unblock check: ${a.level.label} (blocker score ${a.score}/100)`, [{ type: 'strong' }]),
  ];
  if (a.ml) content.push(para(`ML stuck risk: ${a.ml.percent}% (${a.ml.level})`));
  if (a.signals.length) {
    content.push(para('What is in the way:'), bullets(a.signals.map((s) => s.text)));
  }
  content.push(para('Suggested next steps:'), bullets(a.suggestions));
  return { type: 'doc', version: 1, content };
}

const SIGNAL_NAMES = {
  blocker: 'Waiting on another issue',
  unassigned: 'No assignee',
  stale: 'No recent updates',
  overdue: 'Past due date',
  question: 'Unanswered question',
  predicted: 'High ML stuck risk',
};

/** Project-level roll-up for the Stuck work page. */
export function summarizeProject(analyses) {
  const counts = { blocked: 0, atRisk: 0, highMl: 0 };
  const reasons = {};
  for (const a of analyses) {
    if (a.level.label === LEVELS.BLOCKED.label) counts.blocked += 1;
    else if (a.level.label === LEVELS.AT_RISK.label) counts.atRisk += 1;
    if (a.ml && a.ml.level === 'High') counts.highMl += 1;
    for (const type of new Set(a.signals.map((s) => s.type))) {
      reasons[type] = (reasons[type] || 0) + 1;
    }
  }
  const topReasons = Object.entries(reasons)
    .sort((x, y) => y[1] - x[1])
    .map(([type, count]) => ({ type, name: SIGNAL_NAMES[type] || type, count }));
  return { ...counts, total: analyses.length, topReasons };
}
