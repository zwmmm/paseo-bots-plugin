import assert from "node:assert/strict";
import { test } from "node:test";
import { eventTrigger, eventSources } from "../shared/event-tasks.ts";

const github = { source: "github", repository: "demo/repo" };

test("legacy creation filters stay narrow and explicit selections are normalized", () => {
  assert.deepEqual(eventTrigger.parse({ ...github, event: "issues" }).events, ["issues.opened"]);
  assert.deepEqual(eventTrigger.parse({ ...github, events: ["issues", "issues"] }).events, ["issues", "issues.opened"]);
  for (const events of [[], ["ping"], ["merge_group"], ["unknown"]]) {
    assert.equal(eventTrigger.safeParse({ ...github, events }).success, false);
  }
});

// One repository delivery per type in GitHub's webhook event directory.
const fixtures = {
  branch_protection_configuration: {action: "disabled"},
  branch_protection_rule: {action: "created", rule: {}},
  check_run: {action: "completed", check_run: {}},
  check_suite: {action: "completed", check_suite: {}},
  code_scanning_alert: {action: "appeared_in_branch", alert: {tool: {}}},
  code_scanning_analysis: {action: "completed", code_scanning_analysis: {}},
  commit_comment: {action: "created", comment: {}},
  create: {ref_type: "tag", ref: "v1", master_branch: "main"},
  custom_property_values: {action: "updated", new_property_values: [], old_property_values: []},
  delete: {ref_type: "tag", ref: "v1"},
  dependabot_alert: {action: "assignees_changed", alert: {dependency: {}}},
  deploy_key: {action: "created", key: {}},
  deployment: {action: "created", deployment: {}},
  deployment_status: {action: "created", deployment_status: {}, deployment: {}},
  discussion: {action: "answered", discussion: {}},
  discussion_comment: {action: "created", comment: {}, discussion: {}},
  fork: {forkee: {}},
  gollum: {pages: []},
  issue_comment: {action: "created", issue: {}, comment: {}},
  issue_dependencies: {action: "blocked_by_added", blocked_issue: {}, blocking_issue: {}},
  issue_relates_to: {action: "relates_to_added", issue: {}, related_issue: {}},
  issues: {action: "assigned", issue: {id: 1, number: 1}},
  label: {action: "archived", label: {}},
  member: {action: "added", member: {}},
  meta: {action: "deleted", hook: {}, hook_id: 1},
  milestone: {action: "closed", milestone: {}},
  package: {action: "published", package: {}},
  page_build: {build: {}},
  project: {action: "closed", project: {}},
  project_card: {action: "converted", project_card: {}},
  project_column: {action: "created", project_column: {}},
  public: {},
  pull_request: {action: "assigned", pull_request: {id: 2, number: 2}},
  pull_request_review: {action: "dismissed", pull_request: {}, review: {}},
  pull_request_review_comment: {action: "created", pull_request: {}, comment: {}},
  pull_request_review_thread: {action: "resolved", pull_request: {}, thread: {}},
  push: {after: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ref: "refs/heads/main"},
  registry_package: {action: "published", registry_package: {}},
  release: {action: "created", release: {}},
  repository: {action: "archived"},
  repository_advisory: {action: "published", repository_advisory: {}},
  repository_import: {status: "success"},
  repository_ruleset: {action: "created", repository_ruleset: {}},
  repository_vulnerability_alert: {action: "create", alert: {affected_package_name: "demo"}},
  secret_scanning_alert: {action: "assigned", alert: {secret_type: "demo"}},
  secret_scanning_alert_location: {action: "created", alert: {secret_type: "demo"}, location: {}},
  secret_scanning_custom_pattern: {action: "bulk_dry_run_completed", dry_run: {}},
  secret_scanning_scan: {action: "completed", type: "backfill", source: "git", secret_types: []},
  security_and_analysis: {changes: {from: {security_and_analysis: {}}}},
  star: {action: "created", starred_at: null},
  status: {sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", state: "pending"},
  sub_issues: {action: "parent_issue_added", parent_issue: {}, sub_issue: {}},
  team_add: {team: {}},
  watch: {action: "started"},
  workflow_job: {action: "completed", workflow_job: {}},
  workflow_run: {action: "completed", workflow_run: {}},
};

test("every repository type is selectable and uniquely identified before checking the header", async () => {
  const { identifyGitHubEvent } = await import("../server/github-events.ts");
  const choices = eventSources.find(({ source }) => source === "github").events;
  assert.deepEqual([...choices].sort(), [...Object.keys(fixtures), "issues.opened", "pull_request.opened"].sort());
  for (const [event, payload] of Object.entries(fixtures)) {
    assert.ok(eventTrigger.parse({ ...github, events: [event] }).events.includes(event));
    assert.equal(identifyGitHubEvent({ repository: { full_name: "demo/repo" }, sender: {}, ...payload }), event, event);
  }
  for (const conflict of [{ action: "edited", issue: {}, pull_request: {} }, { action: "created", alert: {} },
    { action: "created", issue: {}, release: {} }, { zen: "ping", hook: {} }, { installation: {}, repositories: [] }]) {
    assert.equal(identifyGitHubEvent(conflict), undefined);
  }
});

test("relationship events can omit inaccessible issue objects", async () => {
  const { identifyGitHubEvent } = await import("../server/github-events.ts");
  assert.equal(identifyGitHubEvent({ action: "blocked_by_added", blocked_issue_id: 1 }), "issue_dependencies");
  assert.equal(identifyGitHubEvent({ action: "relates_to_added", issue_id: 1 }), "issue_relates_to");
  assert.equal(identifyGitHubEvent({ action: "parent_issue_removed", sub_issue: { id: 1 } }), "sub_issues");
  assert.equal(identifyGitHubEvent({ action: "relates_to_added", issue_id: 1, comment: {} }), undefined);
});

test("PR synchronization carries push-like SHAs without becoming a push", async () => {
  const { identifyGitHubEvent } = await import("../server/github-events.ts");
  const update = { action: "synchronize", pull_request: { number: 1 }, before: "a".repeat(40), after: "b".repeat(40) };
  assert.equal(identifyGitHubEvent(update), "pull_request");
  assert.equal(identifyGitHubEvent({ ...update, action: "opened" }), undefined);
});

test("only the relevant actions can carry a second event object", async () => {
  const { identifyGitHubEvent } = await import("../server/github-events.ts");
  const issue = { id: 1, number: 2 };
  const milestone = { id: 3 };
  assert.equal(identifyGitHubEvent({ issue, milestone, action: "opened" }), undefined);
  assert.equal(identifyGitHubEvent({ issue, milestone, action: "milestoned" }), "issues");
  assert.equal(identifyGitHubEvent({ issue, type: {}, action: "typed" }), "issues");
  assert.equal(identifyGitHubEvent({ issue, status: {}, action: "status_changed" }), "issues");
  assert.equal(identifyGitHubEvent({ discussion: {}, label: {}, action: "labeled" }), "discussion");
});
