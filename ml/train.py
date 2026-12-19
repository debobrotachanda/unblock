"""Train Unblock's stuck-risk model.

Predicts the probability that a Jira issue gets stuck: it takes more than
30 days to fix, or it is still unresolved months after it was filed.

Data: GitBugs (Patil et al., 2025, CC BY 4.0), the Jira projects Apache Spark,
Hadoop, HBase and Cassandra, 2020-2024. https://github.com/av9ash/gitbugs

Usage:
  git clone --depth 1 https://github.com/av9ash/gitbugs /tmp/gitbugs
  python ml/train.py /tmp/gitbugs

Writes src/model/stuck-model.json (used by the Forge app) and ml/report.json.
"""
import json
import math
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import scipy.sparse as sp
import xgboost as xgb
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, roc_auc_score
from sklearn.model_selection import train_test_split

ROOT = Path(__file__).resolve().parents[1]
GITBUGS = Path(sys.argv[1] if len(sys.argv) > 1 else '/tmp/gitbugs')
PROJECTS = {'SPARK': 'spark/spark_bugs.csv', 'HADOOP': 'hadoop/hadoop_bugs.csv',
            'HBASE': 'hbase/hbase_bugs.csv', 'CASSANDRA': 'cassandra/cassandra_bugs.csv'}
STUCK_DAYS = 30
DESC_CHARS = 1500  # the app reads the same amount of description
OPEN_CUTOFF = pd.Timestamp('2024-09-30')  # unresolved and filed before this = stuck
SEED = 7

# Priority names differ between Jira schemes; map them to one 1-5 scale.
PRIORITY = {'blocker': 5, 'urgent': 5, 'highest': 5, 'critical': 4, 'high': 4,
            'major': 3, 'normal': 3, 'medium': 3, 'minor': 2, 'low': 2,
            'trivial': 1, 'lowest': 1}

# Hand-built numeric features. The JavaScript port in src/model/stuckModel.js
# must compute exactly the same values.
NUMERIC = ['priority_level', 'log_desc_chars', 'log_summary_chars', 'code_blocks',
           'has_stack_trace', 'urls', 'log_desc_lines']


def numeric_features(summary, description):
    desc = description[:DESC_CHARS]
    return [
        None,  # priority filled in by the caller
        math.log1p(len(description)),
        math.log1p(len(summary)),
        len(re.findall(r'\{code|\{noformat|```', desc)),
        1 if re.search(r'Exception|\bat [a-z]+\.[A-Za-z0-9_.$]+\(', desc) else 0,
        len(re.findall(r'https?://', desc)),
        math.log1p(desc.count('\n')),
    ]


def load():
    frames = []
    for proj, rel in PROJECTS.items():
        d = pd.read_csv(GITBUGS / rel, low_memory=False)
        d['project'] = proj
        frames.append(d)
    d = pd.concat(frames, ignore_index=True)
    d['created'] = pd.to_datetime(d['Created'], format='%d/%b/%y %H:%M')
    d['resolved'] = pd.to_datetime(d['Resolved'], format='%d/%b/%y %H:%M', errors='coerce')
    d['Summary'] = d['Summary'].fillna('').astype(str)
    d['Description'] = d['Description'].fillna('').astype(str)
    fixed = d['Resolution'].eq('Fixed') & d['resolved'].notna()
    open_ = d['Resolution'].isna() | d['Resolution'].eq('Unresolved')
    open_ &= ~d['Status'].isin(['Resolved', 'Closed'])
    keep = fixed | (open_ & (d['created'] <= OPEN_CUTOFF))
    d = d[keep].copy()
    days = (d['resolved'] - d['created']).dt.total_seconds() / 86400
    d['days'] = days
    d['stuck'] = np.where(d['resolved'].notna(), days > STUCK_DAYS, True).astype(int)
    return d.reset_index(drop=True)


def text_of(df):
    return (df['Summary'] + ' ' + df['Description'].str.slice(0, DESC_CHARS)).tolist()


def build(df, vec=None):
    if vec is None:
        vec = TfidfVectorizer(lowercase=True, token_pattern=r'(?u)\b\w\w+\b', ngram_range=(1, 2),
                              min_df=25, max_df=0.5, max_features=1500, sublinear_tf=True,
                              norm='l2', smooth_idf=True)
        tf = vec.fit_transform(text_of(df))
    else:
        tf = vec.transform(text_of(df))
    num = []
    for s, desc, p in zip(df['Summary'], df['Description'], df['Priority']):
        row = numeric_features(s, desc)
        row[0] = PRIORITY.get(str(p).strip().lower(), 3)
        num.append(row)
    num = sp.csr_matrix(np.array(num, dtype=np.float64))
    X = sp.hstack([num, tf], format='csr')
    X.eliminate_zeros()  # absent = missing, the same rule the JS port uses
    return X, vec


PARAMS = dict(objective='binary:logistic', eval_metric='auc', max_depth=5, eta=0.05,
              subsample=0.8, colsample_bytree=0.5, min_child_weight=5, tree_method='hist',
              seed=SEED, nthread=2)
ROUNDS = 350


def fit(X, y):
    pos = y.mean()
    return xgb.train({**PARAMS, 'base_score': float(pos)}, xgb.DMatrix(X, label=y), ROUNDS)


def evaluate(df):
    y = df['stuck'].values
    out = {}
    # 1. Random 80/20 split
    tr, te = train_test_split(np.arange(len(df)), test_size=0.2, random_state=SEED, stratify=y)
    Xtr, vec = build(df.iloc[tr])
    Xte, _ = build(df.iloc[te], vec)
    p = fit(Xtr, y[tr]).predict(xgb.DMatrix(Xte))
    top = np.argsort(-p)[: max(1, len(p) // 10)]
    prio = np.array([[PRIORITY.get(str(v).strip().lower(), 3)] for v in df['Priority']])
    base = LogisticRegression().fit(prio[tr], y[tr]).predict_proba(prio[te])[:, 1]
    out['holdout'] = {
        'n_test': int(len(te)), 'stuck_rate': float(y[te].mean()),
        'auc': float(roc_auc_score(y[te], p)), 'pr_auc': float(average_precision_score(y[te], p)),
        'brier': float(brier_score_loss(y[te], p)),
        'precision_top10pct': float(y[te][top].mean()),
        'baseline_priority_auc': float(roc_auc_score(y[te], base)),
    }
    # 2. Leave one project out: does it work on a Jira it has never seen?
    out['leave_one_project_out'] = {}
    for proj in PROJECTS:
        m = df['project'].eq(proj).values
        Xa, v = build(df[~m])
        Xb, _ = build(df[m], v)
        pb = fit(Xa, y[~m]).predict(xgb.DMatrix(Xb))
        out['leave_one_project_out'][proj] = {
            'n': int(m.sum()), 'stuck_rate': float(y[m].mean()),
            'auc': float(roc_auc_score(y[m], pb)),
        }
    return out


def insights(df):
    d = df.copy()
    d['prio'] = [PRIORITY.get(str(v).strip().lower(), 3) for v in d['Priority']]
    d['trace'] = [numeric_features(s, x)[4] for s, x in zip(d['Summary'], d['Description'])]
    fixed = d[d['days'].notna()]
    return {
        'issues': int(len(d)), 'stuck_rate': float(d['stuck'].mean()),
        'median_days_to_fix': float(fixed['days'].median()),
        'stuck_rate_by_priority': {int(k): float(v) for k, v in d.groupby('prio')['stuck'].mean().items()},
        'stuck_rate_with_stack_trace': float(d[d['trace'] == 1]['stuck'].mean()),
        'stuck_rate_without_stack_trace': float(d[d['trace'] == 0]['stuck'].mean()),
        'stuck_rate_by_project': {k: float(v) for k, v in d.groupby('project')['stuck'].mean().items()},
    }


def export(booster, vec, path):
    model = json.loads(booster.save_raw('json').decode())
    learner = model['learner']
    base_score = learner['learner_model_param']['base_score']
    base_score = float(base_score.strip('[]').split(',')[0])
    trees = []
    for t in learner['gradient_booster']['model']['trees']:
        trees.append({
            'l': t['left_children'], 'r': t['right_children'], 'f': t['split_indices'],
            't': [float(np.float32(c)) for c in t['split_conditions']],
            'd': t['default_left'], 'w': [round(float(w), 7) for w in t['base_weights']],
        })
    vocab = vec.vocabulary_
    terms = sorted(vocab, key=vocab.get)
    out = {
        'version': 1, 'stuckDays': STUCK_DAYS, 'descChars': DESC_CHARS,
        'baseMargin': math.log(base_score / (1 - base_score)),
        'numeric': NUMERIC, 'priority': PRIORITY,
        'terms': terms, 'idf': [round(float(x), 7) for x in vec.idf_],
        'trees': trees,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, separators=(',', ':')))
    return out


def main():
    df = load()
    print(f'{len(df)} issues, stuck rate {df.stuck.mean():.3f}')
    report = {'data': 'GitBugs (Patil et al. 2025, CC BY 4.0): Apache Spark, Hadoop, HBase, Cassandra Jira, 2020-2024',
              'label': f'stuck = fixed after more than {STUCK_DAYS} days, or still unresolved and filed before {OPEN_CUTOFF.date()}',
              'params': {**PARAMS, 'rounds': ROUNDS}}
    report['evaluation'] = evaluate(df)
    report['insights'] = insights(df)
    X, vec = build(df)
    booster = fit(X, df['stuck'].values)
    gain = booster.get_score(importance_type='total_gain')
    names = NUMERIC + list(sorted(vec.vocabulary_, key=vec.vocabulary_.get))
    top = sorted(gain.items(), key=lambda kv: -kv[1])[:25]
    report['top_features'] = [(names[int(k[1:])], round(v, 1)) for k, v in top]
    export(booster, vec, ROOT / 'src/model/stuck-model.json')
    # Parity fixtures for the JS test: 300 issues with the Python probability.
    sample = df.sample(300, random_state=SEED)
    Xs, _ = build(sample, vec)
    ps = booster.predict(xgb.DMatrix(Xs))
    fixtures = [{'summary': s, 'description': d, 'priority': str(p), 'p': float(v)}
                for s, d, p, v in zip(sample['Summary'], sample['Description'], sample['Priority'], ps)]
    (ROOT / 'test/fixtures').mkdir(parents=True, exist_ok=True)
    (ROOT / 'test/fixtures/model-parity.json').write_text(json.dumps(fixtures))
    (ROOT / 'ml/report.json').write_text(json.dumps(report, indent=2))
    print(json.dumps(report['evaluation'], indent=2))
    print(json.dumps(report['insights'], indent=2))
    print(report['top_features'][:15])


if __name__ == '__main__':
    main()
