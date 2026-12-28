import { Entity } from "@embabel/realm-types";
import { DAY_MS } from "./issue.ts";
import { nameList } from "./lib/arguments.ts";

// ─── Data shapes ────────────────────────────────────────────────────────────

/**
 * The PR representation a write op returns (the slice we read back). Both endpoints that
 * return it (issues/update and pulls/request-reviewers) send `draft` on a PR, and neither
 * sends `merged`; `merge()` reports that. `draft` stays optional: GitHub's own schema doesn't
 * promise it, and a missing one must not make a write that landed look like a failure.
 */
export interface GitHubPullRequestRecord {
  id?: number;
  number?: number;
  title?: string;
  state?: string;
  draft?: boolean;
  html_url?: string;
  updated_at?: string;
}

/** What `issues/create-comment` returns (PR comments use the issues endpoint). */
export interface GitHubComment {
  id?: number;
  html_url?: string;
  body?: string;
}

/**
 * What `pulls/merge` returns. GitHub always sends `merged`, so it's a plain required boolean,
 * which is also the only kind of boolean the manifest builder can describe.
 */
export interface GitHubMergeResult {
  sha?: string;
  merged: boolean;
  message?: string;
}

/** owner/repo, parsed out of a PR's `html_url`. */
export interface RepoRef {
  owner: string;
  repo: string;
}

/**
 * The `gateway.gh` ops the verbs call, typed. A PR IS an issue for state /
 * comments / labels / assignees, so those reuse the `issues/*` ops keyed by the
 * PR number; merge + review requests use the `pulls/*` ops. Names are the
 * OpenAPI operationIds verbatim, so they are called with brackets:
 * `gh["pulls/merge"](...)`. A write passes its request body under `body`;
 * every other argument is a path or query parameter (see README "Namespace").
 */
interface GitHubGateway {
  gh: {
    "pulls/merge"(args: {
      owner: string;
      repo: string;
      pull_number: number;
      body: {
        merge_method?: "merge" | "squash" | "rebase";
        commit_title?: string;
        commit_message?: string; sha?: string;
      };
    }): Promise<GitHubMergeResult>;
    "pulls/request-reviewers"(args: {
      owner: string;
      repo: string;
      pull_number: number;
      body: { reviewers: string[] };
    }): Promise<GitHubPullRequestRecord>;
    // Shared with issues — a PR's state/comments/labels/assignees live on the issues endpoint.
    "issues/update"(args: {
      owner: string;
      repo: string;
      issue_number: number;
      body: {
        state?: "open" | "closed";
        state_reason?: "completed" | "not_planned" | "reopened";
      };
    }): Promise<GitHubPullRequestRecord>;
    "issues/create-comment"(args: {
      owner: string;
      repo: string;
      issue_number: number;
      body: { body: string };
    }): Promise<GitHubComment>;
    "issues/add-labels"(args: {
      owner: string;
      repo: string;
      issue_number: number;
      body: { labels: string[] };
    }): Promise<unknown>;
    "issues/add-assignees"(args: {
      owner: string;
      repo: string;
      issue_number: number;
      body: { assignees: string[] };
    }): Promise<unknown>;
  };
}

// ─── The type ───────────────────────────────────────────────────────────────

/**
 * A GitHub pull request materialized on demand by virtual cypher (see
 * `types/github.yml` + `producers/github.yml`). The PR-shaped sibling of
 * `GitHubIssue`: the read brings it in transiently and rolls back; a verb acts
 * on the live source, which the rollback never touches.
 *
 * Two kinds of verb (see specs/VIRTUAL_NODE_METHODS.md):
 *  - **pure** — TS compute over the node's own scalar fields (age, staleness,
 *    draft, ready-to-review), no I/O. Only scalars persist on a virtual node, so
 *    these read `state` / `draft` / `comments` / `created_at` — not `labels` /
 *    `requested_reviewers` (objects/arrays, not stored).
 *  - **effectful** — write back through `this.gateway.gh.*`. State / comment /
 *    labels / assignees reuse the `issues/*` ops (a PR is an issue for those);
 *    `merge` and `requestReviewers` use `pulls/*`. GitHub has no `If-Match`
 *    precondition here, so the verbs are written to be idempotent where the API
 *    allows (closing a closed PR, adding a present label).
 *
 * `owner`/`repo` aren't stored; they're parsed from `html_url` (a verb that
 * can't locate the repo throws rather than guessing). A PR's `html_url` is
 * `.../pull/{n}`, so the parser accepts both `/pull/` and `/issues/`.
 */
export class GitHubPullRequest extends Entity {
  // `id` (the identity key) is inherited from Entity.
  /** PR number within its repo — the ops' `pull_number` / `issue_number`. */
  declare number: number;
  declare title?: string;
  declare html_url?: string;
  declare state?: string;
  declare draft?: boolean;
  declare created_at?: string;
  declare updated_at?: string;
  declare comments?: number;

  private get api(): GitHubGateway {
    return this.gateway as unknown as GitHubGateway;
  }

  // ── pure verbs: compute over node state, no I/O ──

  /** Days since the PR was opened. */
  ageDays(now: number = Date.now()): number {
    return this.created_at ? Math.floor((now - Date.parse(this.created_at)) / DAY_MS) : 0;
  }

  /** Days since the PR was last touched. */
  daysSinceUpdate(now: number = Date.now()): number {
    return this.updated_at ? Math.floor((now - Date.parse(this.updated_at)) / DAY_MS) : 0;
  }

  isOpen(): boolean {
    return this.state === "open";
  }

  /** A work-in-progress PR not yet ready for review. */
  isDraft(): boolean {
    return this.draft === true;
  }

  /** Open and out of draft — a reviewer can act on it now. */
  isReadyForReview(): boolean {
    return this.isOpen() && !this.isDraft();
  }

  /** Open and untouched for `days` (default 14) — a candidate for a nudge. */
  isStale(days = 14, now: number = Date.now()): boolean {
    return this.isOpen() && this.daysSinceUpdate(now) > days;
  }

  /** `owner`/`repo` parsed from `html_url`. Throws if it can't be located. */
  repoRef(): RepoRef {
    const m = this.html_url?.match(/github\.com\/([^/]+)\/([^/]+)\/(?:pull|issues)\//);
    if (!m) throw new Error(`cannot locate owner/repo from html_url: ${this.html_url ?? "(none)"}`);
    return { owner: m[1]!, repo: m[2]! };
  }

  /** Short human ref, e.g. `octocat/hello-world#42`. */
  ref(): string {
    const { owner, repo } = this.repoRef();
    return `${owner}/${repo}#${this.number}`;
  }

  // ── effectful verbs: write back through gateway.gh (the source) ──

  /**
   * Merge the PR. `method` selects merge/squash/rebase (default squash). Pass the head commit you
   * looked at as `sha` and GitHub refuses if someone has pushed since.
   */
  async merge(args: { method?: "merge" | "squash" | "rebase"; title?: string; sha?: string; message?: string } = {}): Promise<GitHubMergeResult> {
    const { owner, repo } = this.repoRef();
    return this.api.gh["pulls/merge"]({
      owner,
      repo,
      pull_number: this.number,
      body: {
        merge_method: args.method ?? "squash",
        commit_title: args.title,
        commit_message: args.message,
        ...(args.sha === undefined ? {} : { sha: args.sha }),
      },
    });
  }

  /**
   * Request reviews from GitHub logins, passed as one array: `requestReviewers(["alice"])`
   * (additive). Refuses an empty list, which GitHub rejects, or a blank login.
   */
  async requestReviewers(reviewers: string[]): Promise<GitHubPullRequestRecord> {
    const names = nameList(reviewers, "requestReviewers", "reviewer");
    const { owner, repo } = this.repoRef();
    return this.api.gh["pulls/request-reviewers"]({ owner, repo, pull_number: this.number, body: { reviewers: names } });
  }

  /** Close the PR without merging. `reason` records why. Idempotent. */
  async close(reason: "completed" | "not_planned" = "not_planned"): Promise<GitHubPullRequestRecord> {
    const { owner, repo } = this.repoRef();
    return this.api.gh["issues/update"]({ owner, repo, issue_number: this.number, body: { state: "closed", state_reason: reason } });
  }

  /** Reopen the PR. Idempotent. */
  async reopen(): Promise<GitHubPullRequestRecord> {
    const { owner, repo } = this.repoRef();
    return this.api.gh["issues/update"]({ owner, repo, issue_number: this.number, body: { state: "open", state_reason: "reopened" } });
  }

  /** Add a comment (PR comments go through the issues endpoint). */
  async comment(body: string): Promise<GitHubComment> {
    const { owner, repo } = this.repoRef();
    return this.api.gh["issues/create-comment"]({ owner, repo, issue_number: this.number, body: { body } });
  }

  /**
   * Add labels, passed as one array: `addLabels(["needs-review"])` (additive; GitHub ignores
   * ones already present). Refuses an empty list or a blank label.
   */
  async addLabels(labels: string[]): Promise<unknown> {
    const names = nameList(labels, "addLabels", "label");
    const { owner, repo } = this.repoRef();
    return this.api.gh["issues/add-labels"]({ owner, repo, issue_number: this.number, body: { labels: names } });
  }

  /**
   * Assign GitHub logins, passed as one array: `assign(["octocat"])` (additive; distinct from
   * reviewers). Refuses an empty list or a blank login.
   */
  async assign(assignees: string[]): Promise<unknown> {
    const names = nameList(assignees, "assign", "assignee");
    const { owner, repo } = this.repoRef();
    return this.api.gh["issues/add-assignees"]({ owner, repo, issue_number: this.number, body: { assignees: names } });
  }
}
