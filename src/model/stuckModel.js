// Runs the XGBoost stuck-risk model (trained in ml/train.py) in plain JavaScript,
// so it works inside Forge with no native code and no outside service.
//
// Pipeline, mirroring the Python training code exactly:
//   text = summary + ' ' + first 1500 characters of the description
//   TF-IDF (sklearn: lowercase, tokens of 2+ word characters, 1-2 grams,
//   sublinear tf, smooth idf, L2 norm) + 7 hand-built numeric features
//   -> 350 gradient-boosted trees -> logistic -> probability.
// Zero-valued features count as missing, as in the sparse training matrix.

const TOKEN = /[\p{L}\p{N}_]{2,}/gu;
const STACK_TRACE = /Exception|\bat [a-z]+\.[A-Za-z0-9_.$]+\(/;

// Words too common to make a useful explanation for a person.
const QUIET = new Set(('a an and are as at be been but by can do does for from has have how i if in into is it '
  + 'its of on or should so than that the their then there these this to was we were when which while will with '
  + 'would you not no').split(' '));

const NUMERIC_LABELS = {
  priority_level: 'Priority',
  log_desc_chars: 'Description length',
  log_summary_chars: 'Summary length',
  code_blocks: 'Code blocks in the description',
  has_stack_trace: 'Stack trace in the description',
  urls: 'Links in the description',
  log_desc_lines: 'Description line count',
};

const chars = (s) => Array.from(s || '');

export function createModel(model) {
  const termIndex = new Map(model.terms.map((t, i) => [t, i]));
  const nNum = model.numeric.length;

  function features({ summary = '', description = '', priority = '' }) {
    const descAll = chars(description);
    const desc = descAll.slice(0, model.descChars).join('');
    const values = new Map(); // feature index -> value (non-zero only)
    const set = (i, v) => { if (v !== 0) values.set(i, v); };

    const level = model.priority[String(priority).trim().toLowerCase()] ?? 3;
    set(0, level);
    set(1, Math.log1p(descAll.length));
    set(2, Math.log1p(chars(summary).length));
    set(3, (desc.match(/\{code|\{noformat|```/g) || []).length);
    set(4, STACK_TRACE.test(desc) ? 1 : 0);
    set(5, (desc.match(/https?:\/\//g) || []).length);
    set(6, Math.log1p((desc.match(/\n/g) || []).length));

    const tokens = `${summary} ${desc}`.toLowerCase().match(TOKEN) || [];
    const counts = new Map();
    const add = (term) => {
      const i = termIndex.get(term);
      if (i !== undefined) counts.set(i, (counts.get(i) || 0) + 1);
    };
    tokens.forEach((t, k) => {
      add(t);
      if (k + 1 < tokens.length) add(`${t} ${tokens[k + 1]}`);
    });
    // Same summation order as sklearn (by column index) so the values match to the last bit.
    const tfidf = [...counts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, c]) => [i, (1 + Math.log(c)) * model.idf[i]]);
    let norm = 0;
    tfidf.forEach(([, v]) => { norm += v * v; });
    norm = Math.sqrt(norm);
    tfidf.forEach(([i, v]) => set(nNum + i, v / norm));
    return values;
  }

  // Walks every tree; also attributes each step's change in the score to the
  // feature that was split on (Saabas method), to explain the prediction.
  function score(values) {
    let margin = model.baseMargin;
    const contrib = new Map();
    for (const tree of model.trees) {
      let node = 0;
      while (tree.l[node] !== -1) {
        const f = tree.f[node];
        const raw = values.get(f);
        let next;
        if (raw === undefined) next = tree.d[node] ? tree.l[node] : tree.r[node];
        else next = Math.fround(raw) < tree.t[node] ? tree.l[node] : tree.r[node];
        contrib.set(f, (contrib.get(f) || 0) + tree.w[next] - tree.w[node]);
        node = next;
      }
      margin += tree.t[node]; // leaf value
    }
    return { margin, contrib };
  }

  function label(f) {
    if (f < nNum) return NUMERIC_LABELS[model.numeric[f]] || model.numeric[f];
    return `Mentions "${model.terms[f - nNum]}"`;
  }

  function quiet(f) {
    if (f < nNum) return false;
    return model.terms[f - nNum].split(' ').every((w) => QUIET.has(w));
  }

  function predict(issue) {
    const values = features(issue);
    const { margin, contrib } = score(values);
    const probability = 1 / (1 + Math.exp(-margin));
    // Only features the issue actually has: an absent word is not a reason.
    const drivers = [...contrib.entries()]
      .filter(([f, v]) => v > 0.02 && values.has(f) && !quiet(f))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([f]) => label(f));
    const level = probability >= 0.6 ? 'High' : probability >= 0.35 ? 'Medium' : 'Low';
    return { probability, percent: Math.round(probability * 100), level, drivers };
  }

  return { predict, features, stuckDays: model.stuckDays };
}
