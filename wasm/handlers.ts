// What this realm's methods are reached by. The host finds the class for `issue.close` or
// `pull_request.merge` by the namespace: it is the exported class's name in lower case. The types
// are GitHubIssue and GitHubPullRequest, so each is exported here under its namespace's name.
//
// dist/manifest.json lists every method with the description and the schemas a caller sees: change
// a method there and in its class together.
import { GitHubIssue } from "./issue.ts";
import { GitHubPullRequest } from "./pull-request.ts";

/** The methods of GitHubIssue, in the namespace `issue`. */
export class Issue extends GitHubIssue {}

/** The methods of GitHubPullRequest, in the namespace `pull_request`. */
export class Pull_Request extends GitHubPullRequest {}
