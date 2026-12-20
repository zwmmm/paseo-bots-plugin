import { githubActions, type GitHubEvent } from "../shared/github-events.ts";

type Payload = Record<string, unknown>;
const object = (value: unknown): value is Payload => !!value && typeof value === "object" && !Array.isArray(value);
export const commitId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{40}$/i.test(value);

// Match the signed object combination. Most events have a namesake object.
// Optional companions must not turn a review, comment or deployment into another event.
const shapes: Partial<Record<GitHubEvent, string[]>> = {
  branch_protection_configuration: [], branch_protection_rule: ["rule"],
  code_scanning_alert: ["alert"], commit_comment: ["comment"], create: ["ref_type", "master_branch"],
  custom_property_values: ["new_property_values", "old_property_values"], delete: ["ref_type"],
  dependabot_alert: ["alert"], deploy_key: ["key"], deployment_status: ["deployment_status", "deployment"],
  discussion_comment: ["discussion", "comment"], fork: ["forkee"], gollum: ["pages"],
  issue_comment: ["issue", "comment"], issue_dependencies: [],
  issue_relates_to: [], issues: ["issue"], meta: ["hook", "hook_id"],
  page_build: ["build"], public: [], pull_request_review: ["pull_request", "review"],
  pull_request_review_comment: ["pull_request", "comment"], pull_request_review_thread: ["pull_request", "thread"],
  push: ["after"], repository: [], repository_import: ["status"], repository_vulnerability_alert: ["alert"],
  secret_scanning_alert: ["alert"], secret_scanning_alert_location: ["alert", "location"],
  secret_scanning_custom_pattern: ["dry_run"], secret_scanning_scan: ["type", "source"],
  security_and_analysis: ["changes"], star: ["starred_at"], status: ["sha", "state"],
  sub_issues: ["sub_issue"], team_add: ["team"], watch: [],
};
const companions: Partial<Record<GitHubEvent, string[]>> = {
  issue_dependencies: ["blocked_issue", "blocking_issue"], issue_relates_to: ["issue", "related_issue"],
  sub_issues: ["parent_issue"],
  deployment: ["workflow_run"], deployment_status: ["workflow_run", "check_run"],
  workflow_job: ["deployment"],
};
const catalog = (Object.keys(githubActions) as GitHubEvent[]).map((event) => ({
  event, fields: shapes[event] ?? [event], actions: githubActions[event] as readonly string[],
}));
const markers = new Set([...catalog.flatMap(({ fields }) => fields), ...Object.values(companions).flat()]);

function validField(key: string, value: unknown) {
  switch (key) {
    case "after": case "sha": return commitId(value);
    case "ref_type": return value === "branch" || value === "tag";
    case "pages": case "new_property_values": case "old_property_values": return Array.isArray(value);
    case "hook_id": return Number.isSafeInteger(value);
    case "starred_at": return value === null || typeof value === "string";
    case "master_branch": case "state": case "status": case "type": case "source": return typeof value === "string";
    default: return object(value);
  }
}

function allowsCompanion(event: GitHubEvent, key: string, body: Payload) {
  if (companions[event]?.includes(key)) return true;
  if (event !== "issues" && event !== "pull_request" && event !== "discussion") return false;
  switch (key) {
    case "label": return body.action === "labeled" || body.action === "unlabeled" ||
      (event === "issues" && body.action === "edited");
    case "milestone": return body.action === "milestoned" || body.action === "demilestoned";
    case "type": return event === "issues" && (body.action === "typed" || body.action === "untyped");
    case "status": return event === "issues" && body.action === "status_changed";
    case "after": return event === "pull_request" && body.action === "synchronize" && commitId(body.after);
    default: return false;
  }
}

function distinguishes(event: GitHubEvent, body: Payload) {
  const alert = object(body.alert) ? body.alert : {};
  switch (event) {
    case "issue_dependencies": case "issue_relates_to":
      return companions[event]?.some((key) => object(body[key]) || Number.isSafeInteger(body[key + "_id"]));
    case "code_scanning_alert": return object(alert.tool) || object(alert.rule);
    case "dependabot_alert": return object(alert.dependency) || object(alert.security_advisory);
    case "secret_scanning_alert": case "secret_scanning_alert_location": return typeof alert.secret_type === "string";
    case "security_and_analysis": return object(body.changes) && object(body.changes.from) &&
      "security_and_analysis" in body.changes.from;
    case "push": return typeof body.ref === "string";
    case "public": case "repository": case "watch": case "branch_protection_configuration":
      return Object.keys(body).every((key) =>
        ["action", "repository", "sender", "organization", "enterprise", "installation"].includes(key) ||
        (event === "repository" && key === "changes"));
    default: return true;
  }
}

export function identifyGitHubEvent(body: Payload): GitHubEvent | undefined {
  if ("zen" in body) return;
  const present = Object.keys(body).filter((key) => markers.has(key) && key !== "changes");
  const matches = catalog.filter(({ event, fields, actions }) =>
    (actions.length ? typeof body.action === "string" && actions.includes(body.action) : body.action === undefined) &&
    fields.every((key) => validField(key, body[key])) &&
    present.every((key) => fields.includes(key) || allowsCompanion(event, key, body)) &&
    distinguishes(event, body));
  if (matches.length === 1) return matches[0].event;
}
