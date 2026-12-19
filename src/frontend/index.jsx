import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, Heading, Inline, List, ListItem, Lozenge, ProgressBar,
  SectionMessage, Spinner, Stack, Strong, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const ML_APPEARANCE = { High: 'removed', Medium: 'moved', Low: 'success' };

const App = () => {
  const [analysis, setAnalysis] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    const res = await invoke('getAnalysis');
    if (res.ok) setAnalysis(res.analysis);
    else setError(res.error);
    setLoading(false);
  };

  const post = async () => {
    setPosting(true);
    setError(null);
    const res = await invoke('postSummary');
    if (res.ok) {
      setAnalysis(res.analysis);
      setPosted(true);
    } else {
      setError(res.error);
    }
    setPosting(false);
  };

  useEffect(() => { load(); }, []);

  if (loading) return <Spinner label="Checking what is blocking this issue" />;

  if (error && !analysis) {
    return (
      <SectionMessage appearance="error" title="Unblock could not check this issue">
        <Text>{error}</Text>
        <Button onClick={load}>Try again</Button>
      </SectionMessage>
    );
  }

  const a = analysis;
  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance={a.level.appearance} isBold>{a.level.label}</Lozenge>
        <Text>Blocker score <Strong>{a.score}/100</Strong></Text>
      </Inline>
      <ProgressBar value={a.score / 100} appearance={a.score >= 40 ? 'default' : 'success'} ariaLabel="Blocker score" />

      {a.signals.filter((s) => s.type !== 'predicted').length > 0 && (
        <Stack space="space.050">
          <Heading size="xsmall">What is in the way</Heading>
          <List type="unordered">
            {a.signals.filter((s) => s.type !== 'predicted').map((s, i) => <ListItem key={`s${i}`}>{s.text}</ListItem>)}
          </List>
        </Stack>
      )}

      {a.ml && (
        <Stack space="space.050">
          <Heading size="xsmall">ML stuck risk</Heading>
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={ML_APPEARANCE[a.ml.level]}>{a.ml.level}</Lozenge>
            <Text><Strong>{a.ml.percent}%</Strong> chance this takes over 30 days or stalls</Text>
          </Inline>
          {a.ml.drivers.length > 0 && <Text>Main drivers: {a.ml.drivers.join(' · ')}</Text>}
          <Text>XGBoost model trained on 28,835 real Apache Jira issues.</Text>
        </Stack>
      )}

      <Stack space="space.050">
        <Heading size="xsmall">Suggested next steps</Heading>
        <List type="ordered">
          {a.suggestions.map((s, i) => <ListItem key={`n${i}`}>{s}</ListItem>)}
        </List>
      </Stack>

      {posted && <SectionMessage appearance="success"><Text>Summary posted as a comment.</Text></SectionMessage>}
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}

      <Inline space="space.100">
        {!a.done && (
          <Button appearance="primary" onClick={post} isDisabled={posting}>
            {posting ? 'Posting...' : 'Post summary as comment'}
          </Button>
        )}
        <Button onClick={load}>Refresh</Button>
      </Inline>
      <Text>Tip: ask the Unblock agent in Rovo "Which issues in this project are stuck?"</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
