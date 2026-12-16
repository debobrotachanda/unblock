# Unblock

A Forge app for Jira that finds what is blocking work and tells the team the fastest way to get it moving again. Built for Codegeist 2026 (Apps for Software Teams).

**Demo video:** https://youtu.be/_OrXGpyR23A

- **Jira issue panel**: on every issue, shows a health level (Clear, At risk, Blocked), a blocker score from 0 to 100, what is in the way and the suggested next steps. One click posts the summary as a comment.
- **Stuck work project page**: every open issue in the project ranked by blocker score, with counts and the most common reasons work gets stuck.
- **Rovo agent "Unblock"**: ask "What is blocking this issue?" or "Which issues in this project are stuck?" in Rovo chat.
- **Rovo actions, exposed as MCP tools**: `get-issue-blockers`, `find-stuck-work` and `post-unblock-summary` can be used by the Unblock agent, by other Rovo agents in Rovo Studio, and by outside MCP clients through the `rovo:mcp` module.

## What it checks

| Signal | Points |
|---|---|
| Each open "is blocked by" link (first two count) | +40 each |
| No assignee | +15 |
| No update for 3–6 days / 7+ days | +10 / +20 |
| Past its due date | +20 |
| Latest comment asks a question that has waited a day or more | +15 |

40 or more = **Blocked**, 15–39 = **At risk**, below 15 = **Clear**. Done issues are always Clear.

## Deploy it (about 15 minutes)

You need Node.js 22 or newer, an Atlassian Cloud site with Jira and Rovo (a free developer site works: https://go.atlassian.com/cloud-dev), and an Atlassian API token.

```bash
npm install -g @forge/cli
forge login                      # email + API token from https://id.atlassian.com/manage/api-tokens

cd unblock
npm install
forge register                   # registers your own copy of the app and writes its app ID into manifest.yml
forge deploy -e production       # use production so judges get a stable build
forge install -e production --product jira --site YOUR-SITE.atlassian.net
```

The `app.id` in `manifest.yml` belongs to the original author's app. `forge register` replaces it with your own.

Run `npm test` to run the unit tests for the scoring logic.

After installing, open a Jira project and find **Stuck work** in the project sidebar (under Apps if your sidebar groups them).

## Make the installation link for judges

1. Open https://developer.atlassian.com/console/myapps/ and pick **Unblock**.
2. Go to **Distribution**, set sharing to **Enabled**, fill in the short form (no personal data is stored, so answer the privacy questions accordingly) and save.
3. Copy the **Installation URL**. That is the link Devpost asks for.
4. The **App ID** Devpost asks for is shown on the app's **Overview** page.

## Set up demo data

In one Jira project (for example SCRUM) create:

1. `Checkout page redesign`: assigned to you, linked **is blocked by** issue 2.
2. `Payments API v2`: leave it unassigned and in To Do.
3. `Fix flaky login test`: due date a few days in the past, and a comment "Can we skip this for the release?"
4. `Update onboarding copy`: assigned, recently updated (this one should be Clear).

Staleness needs real time to pass, so you can show the other signals in the demo and mention staleness.

## Note for after the hackathon

From January 5, 2027, Atlassian requires apps that use `rovo:mcp` to also define `app.rovo` metadata. Add it before you deploy again after that date.
