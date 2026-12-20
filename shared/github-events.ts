// Repository availability and actions: https://docs.github.com/en/webhooks/webhook-events-and-payloads
export const githubActions = {
  branch_protection_configuration: ["disabled", "enabled"],
  branch_protection_rule: ["created", "deleted", "edited"],
  check_run: ["completed", "created", "requested_action", "rerequested"],
  check_suite: ["completed", "requested", "rerequested"],
  code_scanning_alert: ["appeared_in_branch", "closed_by_user", "created", "fixed", "reopened", "reopened_by_user", "updated_assignment"],
  code_scanning_analysis: ["completed"],
  commit_comment: ["created"],
  create: [],
  custom_property_values: ["updated"],
  delete: [],
  dependabot_alert: ["assignees_changed", "auto_dismissed", "auto_reopened", "created", "dismissed", "fixed", "reintroduced", "reopened", "withdrawn"],
  deploy_key: ["created", "deleted"],
  deployment: ["created"],
  deployment_status: ["created"],
  discussion: ["answered", "category_changed", "closed", "created", "deleted", "edited", "labeled", "locked", "pinned", "reopened", "transferred", "unanswered", "unlabeled", "unlocked", "unpinned"],
  discussion_comment: ["created", "deleted", "edited"],
  fork: [],
  gollum: [],
  issue_comment: ["created", "deleted", "edited", "pinned", "unpinned"],
  issue_dependencies: ["blocked_by_added", "blocked_by_removed", "blocking_added", "blocking_removed"],
  issue_relates_to: ["relates_to_added", "relates_to_removed"],
  issues: ["assigned", "closed", "deleted", "demilestoned", "edited", "field_added", "field_removed", "labeled", "locked", "milestoned", "opened", "pinned", "reopened", "status_changed", "transferred", "typed", "unassigned", "unlabeled", "unlocked", "unpinned", "untyped"],
  label: ["archived", "created", "deleted", "edited", "unarchived"],
  member: ["added", "edited", "removed"],
  meta: ["deleted"],
  milestone: ["closed", "created", "deleted", "edited", "opened"],
  package: ["published", "updated"],
  page_build: [],
  project: ["closed", "created", "deleted", "edited", "reopened"],
  project_card: ["converted", "created", "deleted", "edited", "moved"],
  project_column: ["created", "deleted", "edited", "moved"],
  public: [],
  pull_request: ["assigned", "auto_merge_disabled", "auto_merge_enabled", "closed", "converted_to_draft", "demilestoned", "dequeued", "edited", "enqueued", "labeled", "locked", "milestoned", "opened", "ready_for_review", "reopened", "review_request_removed", "review_requested", "stacked", "synchronize", "unassigned", "unlabeled", "unlocked"],
  pull_request_review: ["dismissed", "edited", "submitted"],
  pull_request_review_comment: ["created", "deleted", "edited"],
  pull_request_review_thread: ["resolved", "unresolved"],
  push: [],
  registry_package: ["published", "updated"],
  release: ["created", "deleted", "edited", "prereleased", "published", "released", "unpublished"],
  repository: ["archived", "created", "deleted", "edited", "privatized", "publicized", "renamed", "transferred", "unarchived"],
  repository_advisory: ["published", "reported"],
  repository_import: [],
  repository_ruleset: ["created", "deleted", "edited"],
  repository_vulnerability_alert: ["create", "dismiss", "reopen", "resolve"],
  secret_scanning_alert: ["assigned", "created", "metadata_created", "metadata_removed", "publicly_leaked", "reopened", "resolved", "unassigned", "validated"],
  secret_scanning_alert_location: ["created"],
  secret_scanning_custom_pattern: ["bulk_dry_run_completed"],
  secret_scanning_scan: ["completed"],
  security_and_analysis: [],
  star: ["created", "deleted"],
  status: [],
  sub_issues: ["parent_issue_added", "parent_issue_removed", "sub_issue_added", "sub_issue_removed"],
  team_add: [],
  watch: ["started"],
  workflow_job: ["completed", "in_progress", "queued", "waiting"],
  workflow_run: ["completed", "in_progress", "requested"],
} as const;

export type GitHubEvent = keyof typeof githubActions;
export type GitHubChoice = GitHubEvent | "issues.opened" | "pull_request.opened";
export const githubChoices: GitHubChoice[] = [
  "issues.opened", "pull_request.opened", ...Object.keys(githubActions) as GitHubEvent[],
];

export function normalizeChoices(events: GitHubChoice[]) {
  const selected = new Set(events);
  if (selected.has("issues")) selected.add("issues.opened");
  if (selected.has("pull_request")) selected.add("pull_request.opened");
  return [...selected];
}
