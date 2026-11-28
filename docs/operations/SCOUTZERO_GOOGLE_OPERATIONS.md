# ScoutZero Google operations

This workflow does not replace the reviewed BZE-359 production setup. Keep
Google authentication and both enable flags off until the controls below are
reviewed and verified. A merged workflow is not evidence of live access.

## Request one operation

Use the [operations issue](https://github.com/Bet-Zero/scoutzero/issues/695)
from either GitHub or Codex. An optional repository variable
`SCOUTZERO_GOOGLE_COMMAND_ISSUE` can override it with exactly one Issue or PR
number; an invalid value disables the comment route. From that thread, a new comment
from the repository owner, directly or through the verified Codex GitHub app,
must contain exactly one of these commands:

- `/scoutzero-google status`
- `/scoutzero-google rules`
- `/scoutzero-google index-team`
- `/scoutzero-google index-affected`
- `/scoutzero-google packages`

The GitHub workflow-dispatch form accepts the same list when used by the
owner. The comment route never checks out the author's branch, and a request
does not authorize production. Always create a new request; edits and old
workflow retries are not approvals.

For an inert smoke test, leave `SCOUTZERO_READS_ENABLED` unset and post the
exact status command. The request job should report recognized status and
the executor must be skipped. This tests transport only.

## One-time authorization boundary

1. Protect `main` with an active no-bypass branch ruleset: require a pull
   request and `PR Validation (Diff-based)` from GitHub Actions (app 15368);
   prohibit force-push and branch deletion. Use explicit branch pattern
   `main`, not the default-branch alias. A second human PR reviewer
   is not required. Independently review security workflow changes before
   merging. Verify the empty bypass list with an authorized GitHub admin
   view; the public effective-rules API cannot attest bypass identities.
2. Create four environments restricted to exact branch `main`:
   `scoutzero-google-read`, `scoutzero-google-rules`,
   `scoutzero-google-indexes`, and `scoutzero-google-packages`. Leave
   the first free of reviewers and delay gates; require the sole owner and disable admin bypass
   on each write environment. Leave **Prevent self-review** off: the approved
   owner account is also the identity used by the request tool. Keep code agents unable to approve as the
   owner; verify the actual connector and CLI credential scope before
   enabling writes. If not separable, leave writes disabled.
3. Use the separately reviewed one-time Google setup to give these four
   environments distinct short-lived Google identities. GitHub's stable
   caller and worker paths on protected main are the trust boundary. No
   owner Google credentials are passed to a workflow. Install provider and
   account variables in their own corresponding environments; do not share
   writer credentials with the reader. Use the scoped Linear archive key
   only as a protected package environment secret; never a repo-wide secret.
4. Enable read via repository variable `SCOUTZERO_READS_ENABLED=yes` only
   after approved live trust verification. It prints only reviewed
   Rules/baseline/different and index readiness labels. Enable writes via
   `SCOUTZERO_WRITES_ENABLED=yes` only in each explicitly authorized
   protected write environment. Every write still needs a real approval for
   that run. The Rules lane requires the approved current Ruleset identifier;
   maintain a separate exclusive change window with other Rules editors.

Ordinary reviewed changes to fixed workflow code or operation payloads can
land through the same protected main path without editing Google IAM. A new
workflow path, project, or broader permission is a separate security change.
