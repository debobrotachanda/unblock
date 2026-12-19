// Rovo actions. The same functions are exposed to external AI tools through the rovo:mcp module.
import { analyzeIssueByKey, findStuckWork as findStuck, postSummary, normalizeIssueKey, normalizeProjectKey } from './jira';
import { toText } from './analysis';

// When the user is looking at an issue in Jira, Rovo passes it in payload.context.
const contextIssueKey = (payload) => payload?.context?.jira?.issueKey;
const contextProjectKey = (payload) => payload?.context?.jira?.projectKey;

const fail = (e) => `Unblock could not finish: ${e.message}`;

export async function getIssueBlockers(payload) {
  try {
    const key = normalizeIssueKey(payload?.issueKey || contextIssueKey(payload));
    return toText(await analyzeIssueByKey(key));
  } catch (e) {
    console.error('getIssueBlockers failed', e);
    return fail(e);
  }
}

export async function findStuckWork(payload) {
  try {
    const projectKey = normalizeProjectKey(payload?.projectKey || contextProjectKey(payload));
    const results = await findStuck(projectKey, payload?.limit);
    if (!results.length) return `No stuck open issues found in ${projectKey}.`;
    const lines = results.map((a, i) => {
      const reason = a.signals[0]?.text || 'needs attention';
      const ml = a.ml ? ` ML stuck risk ${a.ml.percent}%.` : '';
      return `${i + 1}. ${a.key} "${a.summary}": ${a.level.label}, score ${a.score}/100.${ml} Main reason: ${reason}.`;
    });
    return [`Most stuck open issues in ${projectKey}:`, ...lines].join('\n');
  } catch (e) {
    console.error('findStuckWork failed', e);
    return fail(e);
  }
}

export async function postUnblockSummary(payload) {
  try {
    const key = normalizeIssueKey(payload?.issueKey || contextIssueKey(payload));
    const analysis = await postSummary(key);
    return `Posted the Unblock summary as a comment on ${key}.\n\n${toText(analysis)}`;
  } catch (e) {
    console.error('postUnblockSummary failed', e);
    return fail(e);
  }
}
