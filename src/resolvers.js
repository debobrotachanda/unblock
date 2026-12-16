import Resolver from '@forge/resolver';
import { analyzeIssueByKey, findStuckWork, postSummary } from './jira';

const resolver = new Resolver();

const currentIssueKey = (context) => context?.extension?.issue?.key;

resolver.define('getAnalysis', async ({ context }) => {
  try {
    return { ok: true, analysis: await analyzeIssueByKey(currentIssueKey(context)) };
  } catch (e) {
    console.error('getAnalysis failed', e);
    return { ok: false, error: e.message };
  }
});

resolver.define('postSummary', async ({ context }) => {
  try {
    return { ok: true, analysis: await postSummary(currentIssueKey(context)) };
  } catch (e) {
    console.error('postSummary failed', e);
    return { ok: false, error: e.message };
  }
});

resolver.define('getStuckWork', async ({ context }) => {
  try {
    const projectKey = context?.extension?.project?.key;
    const issues = await findStuckWork(projectKey, 100, { maxLimit: 100 });
    return { ok: true, projectKey, issues };
  } catch (e) {
    console.error('getStuckWork failed', e);
    return { ok: false, error: e.message };
  }
});

export const handler = resolver.getDefinitions();
