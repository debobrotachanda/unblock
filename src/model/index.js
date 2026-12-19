import modelJson from './stuck-model.json';
import { createModel } from './stuckModel';

// XGBoost stuck-risk model trained on 28,835 Apache Jira issues (see ml/train.py).
export const stuckModel = createModel(modelJson);
export const predictStuck = (issue) => stuckModel.predict(issue);
