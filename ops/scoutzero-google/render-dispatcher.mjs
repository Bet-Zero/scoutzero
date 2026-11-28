// Run only after reviewed worker is committed; emits the GitHub entry-point YAML, not credentials.
const [sha, ...extra] = process.argv.slice(2);
if (extra.length || !/^[a-f0-9]{40}$/.test(sha ?? '') || /^0+$/.test(sha)) throw Error('Supply the exact approved reusable Worker commit SHA.');
process.stdout.write(`name: ScoutZero Google operations
on:
  workflow_dispatch:
    inputs:
      operation:
        description: Exact reviewed operation
        required: true
        type: choice
        options:
          - rules
          - index-team
          - index-affected
          - packages
permissions: {}
concurrency:
  group: scoutzero-google-operations
  cancel-in-progress: false
jobs:
  execute:
    if: github.repository_id == '997820257' && github.repository_owner_id == '205859440' && github.ref == 'refs/heads/main'
    uses: Bet-Zero/scoutzero/.github/workflows/scoutzero-google-operations-worker.yml@${sha}
    permissions:
      contents: read
      actions: read
      id-token: write
    secrets:
      SCOUTZERO_LINEAR_ARCHIVE_READ_KEY: \${{ secrets.SCOUTZERO_LINEAR_ARCHIVE_READ_KEY }}
    with:
      operation: \${{ inputs.operation }}
`);
