import { readFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const OPERATIONS = new Set(['status', 'rules', 'index-team', 'index-affected', 'packages']);
const REPOSITORY_ID = 997820257;
const OWNER_ID = 205859440;
const CODEX_APP_ID = 1144995;
const PREFIX = '/scoutzero-google ';
const DEFAULT_REQUEST_THREAD = '695';

function trusted(actor) { return actor?.id===OWNER_ID && actor.type==='User'; }

export function selectOperation({ event, eventName, ref, requestThread }) {
  if (ref !== 'refs/heads/main' || event?.repository?.default_branch !== 'main' ||
      event.repository.id !== REPOSITORY_ID || event.repository.owner?.id !== OWNER_ID ||
      !trusted(event.sender)) return '';
  if (eventName === 'workflow_dispatch')
    return OPERATIONS.has(event.inputs?.operation) ? event.inputs.operation : '';
  const thread = requestThread===undefined || requestThread==='' ? DEFAULT_REQUEST_THREAD : requestThread;
  if (eventName !== 'issue_comment' || event.action !== 'created' ||
      typeof thread !== 'string' || !/^[1-9][0-9]{0,8}$/.test(thread) ||
      event.issue?.number !== Number(thread) || !trusted(event.comment?.user) ||
      (event.comment.performed_via_github_app != null && event.comment.performed_via_github_app.id!==CODEX_APP_ID) ||
      event.comment.user.id !== event.sender.id || !Number.isSafeInteger(event.comment.id) ||
      typeof event.comment.body !== 'string' || !event.comment.body.startsWith(PREFIX)) return '';
  const operation = event.comment.body.slice(PREFIX.length);
  return OPERATIONS.has(operation) ? operation : '';
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const operation = selectOperation({
      event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8')),
      eventName: process.env.GITHUB_EVENT_NAME,
      ref: process.env.GITHUB_REF,
      requestThread: process.env.SCOUTZERO_GOOGLE_COMMAND_ISSUE,
    });
    if (operation) console.log('Recognized ScoutZero operation: ' + operation);
    appendFileSync(process.env.GITHUB_OUTPUT, 'operation=' + operation + '\n');
  } catch {
    console.error('Unable to validate ScoutZero operation request.');
    process.exitCode = 1;
  }
}
