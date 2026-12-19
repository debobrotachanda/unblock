import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge, Button, DynamicTable, EmptyState, Heading, Inline, Link, Lozenge,
  SectionMessage, Spinner, Stack, Strong, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const head = {
  cells: [
    { key: 'issue', content: 'Issue', isSortable: true },
    { key: 'health', content: 'Health', isSortable: true },
    { key: 'score', content: 'Score', isSortable: true },
    { key: 'ml', content: 'ML risk', isSortable: true },
    { key: 'reason', content: 'Main reason' },
    { key: 'next', content: 'Next step' },
    { key: 'owner', content: 'Assignee', isSortable: true },
  ],
};

const toRow = (a) => ({
  key: a.key,
  cells: [
    { key: a.key, content: <Text><Link href={`/browse/${a.key}`}>{a.key}</Link> {a.summary}</Text> },
    { key: a.score, content: <Lozenge appearance={a.level.appearance}>{a.level.label}</Lozenge> },
    { key: a.score, content: <Badge appearance={a.score >= 40 ? 'important' : 'default'}>{a.score}</Badge> },
    { key: a.ml ? a.ml.percent : -1, content: <Text>{a.ml ? `${a.ml.percent}%` : '–'}</Text> },
    { key: 'reason', content: <Text>{a.signals[0]?.text || ''}</Text> },
    { key: 'next', content: <Text>{a.suggestions[0] || ''}</Text> },
    { key: a.assignee || '~', content: <Text>{a.assignee || 'Unassigned'}</Text> },
  ],
});

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setError(null);
    const res = await invoke('getStuckWork');
    if (res.ok) setData(res);
    else setError(res.error);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  if (loading) return <Spinner label="Scanning open issues" />;
  if (error) {
    return (
      <SectionMessage appearance="error" title="Unblock could not scan this project">
        <Text>{error}</Text>
        <Button onClick={load}>Try again</Button>
      </SectionMessage>
    );
  }

  const { issues, projectKey, summary } = data;

  if (!issues.length) {
    return (
      <EmptyState
        header="Nothing is stuck"
        description={`Every open issue in ${projectKey} is moving. Nice work.`}
      />
    );
  }

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading size="medium">Stuck work in {projectKey}</Heading>
        <Inline space="space.200" alignBlock="center" shouldWrap>
          <Inline space="space.050" alignBlock="center">
            <Lozenge appearance="removed" isBold>Blocked</Lozenge><Strong>{summary.blocked}</Strong>
          </Inline>
          <Inline space="space.050" alignBlock="center">
            <Lozenge appearance="moved" isBold>At risk</Lozenge><Strong>{summary.atRisk}</Strong>
          </Inline>
          <Text>High ML risk <Strong>{summary.highMl}</Strong></Text>
          <Button onClick={load}>Refresh</Button>
        </Inline>
        {summary.topReasons.length > 0 && (
          <Text>
            Most common reasons: {summary.topReasons.slice(0, 3).map((r) => `${r.name} (${r.count})`).join(', ')}.
          </Text>
        )}
      </Stack>

      <DynamicTable
        label="Stuck issues ranked by blocker score"
        head={head}
        rows={issues.map(toRow)}
        rowsPerPage={15}
        defaultSortKey="score"
        defaultSortOrder="DESC"
      />

      <Text>ML risk: chance an issue takes over 30 days or stalls, from an XGBoost model trained on 28,835 real Apache Jira issues.</Text>
      <Text>Tip: open Rovo chat and ask the Unblock agent "What is blocking {issues[0].key}?"</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
