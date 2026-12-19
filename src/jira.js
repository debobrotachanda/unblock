import api, { route } from '@forge/api';
import { ISSUE_FIELDS, analyzeIssue, toAdfComment, summarizeProject } from './analysis';
import { predictStuck } from './model';

const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
const PROJECT_RE = /^[A-Z][A-Z0-9_]+$/;

export const normalizeIssueKey = (key) => {
  const k = String(key || '').trim().toUpperCase();
  if (!KEY_RE.test(k)) throw new Error(`"${key}" is not a valid Jira issue key (expected something like SCRUM-12).`);
  return k;
};

export const normalizeProjectKey = (key) => {
  const k = String(key || '').trim().toUpperCase();
  if (!PROJECT_RE.test(k)) throw new Error(`"${key}" is not a valid Jira project key (expected something like SCRUM).`);
  return k;
};

async function readJson(res, what) {
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira returned ${res.status} while ${what}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

export async function fetchIssue(issueKey) {
  const res = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=${ISSUE_FIELDS.join(',')}`,
    { headers: { Accept: 'application/json' } },
  );
  return readJson(res, `reading ${issueKey}`);
}

/** Look up who owns each open blocker (max 5) so suggestions can name people. */
async function fetchBlockerOwners(blockerKeys) {
  const details = {};
  await Promise.all(blockerKeys.slice(0, 5).map(async (key) => {
    try {
      const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=assignee`, {
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const data = await res.json();
        details[key] = { assignee: data.fields?.assignee?.displayName || null };
      }
    } catch (e) {
      // A blocker the user cannot see is still reported, just without an owner.
    }
  }));
  return details;
}

export async function analyzeIssueByKey(issueKey) {
  const issue = await fetchIssue(issueKey);
  const first = analyzeIssue(issue, { predict: predictStuck });
  if (!first.blockers?.length) return first;
  const blockerDetails = await fetchBlockerOwners(first.blockers.map((b) => b.key));
  return analyzeIssue(issue, { blockerDetails, predict: predictStuck });
}

export async function findStuckWork(projectKey, limit = 10, { maxLimit = 20 } = {}) {
  const jql = `project = "${projectKey}" AND statusCategory != Done ORDER BY updated ASC`;
  const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, maxResults: 100, fields: ISSUE_FIELDS }),
  });
  const data = await readJson(res, `searching ${projectKey}`);
  const mlRisk = (a) => (a.ml ? a.ml.probability : 0);
  return (data.issues || [])
    .map((issue) => analyzeIssue(issue, { predict: predictStuck }))
    .filter((a) => a.score > 0 || mlRisk(a) >= 0.5)
    .sort((a, b) => b.score - a.score || mlRisk(b) - mlRisk(a))
    .slice(0, Math.max(1, Math.min(maxLimit, Number(limit) || 10)));
}

export async function projectReport(projectKey) {
  const issues = await findStuckWork(projectKey, 100, { maxLimit: 100 });
  return { projectKey, issues, summary: summarizeProject(issues) };
}

export async function postSummary(issueKey) {
  const analysis = await analyzeIssueByKey(issueKey);
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: toAdfComment(analysis) }),
  });
  await readJson(res, `commenting on ${issueKey}`);
  return analysis;
}
