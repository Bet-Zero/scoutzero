import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { pathToFileURL } from 'node:url';

const release = Object.freeze({
  project: 'scoutzero-bf1ae',
  baselineSha256: '9689576ca2c543f564857982a13d49effb6ddf131c0bf5a985171deea39e6df6',
  rulesSha256: '1ac1bcea447d13e59ab74d62555df9339c3ecb031327de92c4d336ac4dc722a1',
});
const checkedOut = new URL('../../approved-installer/', import.meta.url);
const indexFields = [
  ['teamCodes', 'occurredAt'],
  ['teamsAffected', 'timestamp'],
];

function pinnedIndexes(readManifest = () => readFileSync(new URL('firestore.indexes.json',checkedOut))) {
  const expected = indexFields.map(([array, descending]) => ({
    collectionGroup: 'events',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath:array, arrayConfig:'CONTAINS' },
      { fieldPath:descending, order:'DESCENDING' },
    ],
  }));
  const manifest = JSON.parse(readManifest());
  if (JSON.stringify(manifest) !== JSON.stringify({indexes:expected,fieldOverrides:[]}))
    throw Error('Exact approved index definitions differ.');
  return expected;
}
const sha = data => createHash('sha256').update(data).digest('hex');
const rulesOrigin = 'https://firebaserules.googleapis.com/v1/';
const fsOrigin = 'https://firestore.googleapis.com/v1/';
const releaseName = 'projects/' + release.project + '/releases/cloud.firestore';
const collectionGroups = 'projects/' + release.project + '/databases/(default)/collectionGroups/';
const indexParent = collectionGroups + 'events';
const operationPrefix = 'projects/' + release.project + '/databases/(default)/operations/';
const isRuleset = name => typeof name === 'string' && new RegExp('^projects/' + release.project + '/rulesets/[a-zA-Z0-9_-]+$').test(name);

export function client(token, fetcher = fetch) {
  if (!token || /[\r\n]/.test(token)) throw Error('No authorized Google access token.');
  return async (base, route, method = 'GET', body) => {
    if (![rulesOrigin,fsOrigin].includes(base)) throw Error('Unexpected Google endpoint.');
    let res;
    try {
      res = await fetcher(base + route, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type':'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    } catch { throw Error('Google operation outcome is uncertain; inspect live state before retrying.'); }
    if (!res.ok) throw Error('Google API returned HTTP ' + res.status + '; inspect live state before retrying.');
    try { return await res.json(); }
    catch { throw Error('Invalid Google API response; inspect live state before retrying.'); }
  };
}

export function pinnedCandidate() {
  const baseline = new URL('tests/fixtures/architect/normalWorldProductionBaseline.rules', checkedOut);
  const patch = readFileSync(new URL('docs/operations/ARCHITECT_WORLD_RULES.patch', checkedOut));
  if (sha(readFileSync(baseline)) !== release.baselineSha256) throw Error('Baseline digest mismatch.');
  if (!patch.toString().startsWith('--- a/firestore.rules\n+++ b/firestore.rules\n') ||
      patch.toString().split('\n').filter(line => /^(--- |\+\+\+ )/.test(line)).length !== 2)
    throw Error('Unexpected patch target.');
  const out = execFileSync('patch', ['--batch','--silent','--fuzz=0','--output=-',baseline.pathname], { input: patch, stdio:'pipe' });
  if (sha(out) !== release.rulesSha256) throw Error('Candidate digest mismatch.');
  return out.toString('utf8');
}
async function readActive(call) {
  const active = await call(rulesOrigin, releaseName);
  if (active.name !== releaseName || !isRuleset(active.rulesetName)) throw Error('Unexpected live Rules release.');
  const src = await call(rulesOrigin, active.rulesetName);
  const files = src.source?.files;
  if (src.name !== active.rulesetName || files?.length !== 1 || !['firestore.rules','firestore.owner-preview.rules'].includes(files[0].name) || typeof files[0].content !== 'string')
    throw Error('Unexpected live Rules source format.');
  return { name: active.rulesetName, filename: files[0].name, digest: sha(files[0].content) };
}

export async function deployRules(call, expectedRuleset, { loadCandidate=pinnedCandidate, pins=release }={}) {
  if (!isRuleset(expectedRuleset)) throw Error('No approved current Ruleset identifier.');
  const candidate = loadCandidate();
  if (sha(candidate) !== pins.rulesSha256) throw Error('Candidate digest mismatch.');
  const old = await readActive(call);
  if (old.digest === pins.rulesSha256 && old.filename === 'firestore.rules') return { status:'already-active-exact-candidate', ruleset:old.name };
  if (old.name !== expectedRuleset || old.digest !== pins.baselineSha256) throw Error('Live Rules drifted; no release written.');
  const next = await call(rulesOrigin, 'projects/' + release.project + '/rulesets', 'POST', { source:{ files:[{ name:'firestore.rules', content:candidate }] } });
  if (!isRuleset(next.name) || next.name === old.name) throw Error('Ruleset create result unverifiable; live release not changed by this worker.');
  const staged = await call(rulesOrigin, next.name);
  const stagedFiles = staged.source?.files;
  if (staged.name !== next.name || stagedFiles?.length !== 1 || stagedFiles[0].name !== 'firestore.rules' ||
      typeof stagedFiles[0].content !== 'string' || sha(stagedFiles[0].content) !== pins.rulesSha256)
    throw Error('Staged Ruleset digest could not be verified; live release not changed by this worker.');
  const beforePatch = await readActive(call);
  if (beforePatch.name !== old.name || beforePatch.digest !== old.digest) throw Error('Live Rules changed before activation. An unattached Ruleset may exist.');
  // Firebase offers no CAS today. The approved exclusive maintenance interval must rule out manual editors.
  const changed = await call(rulesOrigin, releaseName, 'PATCH', { release:{ name:releaseName, rulesetName:next.name }, updateMask:'rulesetName' });
  const confirmed = await readActive(call);
  if (changed.name !== releaseName || changed.rulesetName !== next.name || confirmed.name !== next.name || confirmed.filename !== 'firestore.rules' || confirmed.digest !== pins.rulesSha256)
    throw Error('Rules activation could not be verified; inspect live state before any retry.');
  return { status:'activated-and-verified', ruleset:next.name, rollbackRuleset:old.name };
}

const expectedFields = item => item.fields.map(({fieldPath, order, arrayConfig}) => arrayConfig ? [fieldPath,'array',arrayConfig] : [fieldPath,'order',order]);
function equivalent(actual, target) {
  if (actual.queryScope !== target.queryScope || ![undefined,'ANY_API','API_SCOPE_UNSPECIFIED'].includes(actual.apiScope) ||
      actual.density !== undefined && !['SPARSE_ALL','DENSITY_UNSPECIFIED'].includes(actual.density) || (actual.multikey !== undefined && actual.multikey !== false) || (actual.unique !== undefined && actual.unique !== false))
    return false;
  if (!Array.isArray(actual.fields)) return false;
  const fields = [...actual.fields];
  if (fields.at(-1)?.fieldPath === '__name__') {
    const suffix = fields.pop();
    if (suffix.order !== 'DESCENDING' || suffix.arrayConfig !== undefined || suffix.vectorConfig !== undefined) return false;
  }
  if (fields.some(f=>f.vectorConfig !== undefined || (f.order !== undefined && f.arrayConfig !== undefined))) return false;
  return JSON.stringify(expectedFields({fields})) === JSON.stringify(expectedFields(target));
}
async function findIndexes(call, target, listParent = indexParent) {
  const matches = [];
  let next = '';
  for (let page=0; page<25;page++) {
    const parameters = [];
    if (listParent === indexParent) parameters.push('pageSize=100');
    if (next) parameters.push('pageToken=' + encodeURIComponent(next));
    const query = parameters.length ? '?' + parameters.join('&') : '';
    const result = await call(fsOrigin, listParent + '/indexes' + query);
    if (!result || result.indexes !== undefined && !Array.isArray(result.indexes)) throw Error('Invalid index inventory.');
    for (const existing of result.indexes ?? []) {
      if (listParent !== indexParent) {
        const name = existing?.name;
        if (typeof name !== 'string' || !name.startsWith(collectionGroups))
          throw Error('Unexpected index name.');
        const parts = name.slice(collectionGroups.length).split('/');
        if (parts.length !== 3 || !parts[0] || parts[1] !== 'indexes' || !parts[2])
          throw Error('Unexpected index name.');
        if (parts[0] !== target.collectionGroup) continue;
      }
      if (equivalent(existing, target)) {
        if (typeof existing.name !== 'string' || !existing.name.startsWith(indexParent + '/indexes/')) throw Error('Unexpected index name.');
        matches.push(existing);
      }
    }
    next = result.nextPageToken;
    if (!next) return matches;
}
  throw Error('Index inventory exceeds verification bound.');
}

class StatusFailure extends Error {}

export async function readStatus(call, readManifest) {
  let phase = 'rules-release';
  try {
    return await inspect();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const http = /^Google API returned HTTP ([1-5][0-9]{2}); inspect live state before retrying\.$/.exec(message);
    const reason = http ? 'http-' + http[1] :
      message === 'Google operation outcome is uncertain; inspect live state before retrying.' ? 'transport' :
      message === 'Invalid Google API response; inspect live state before retrying.' ? 'invalid-json' : 'verification';
    throw new StatusFailure('ScoutZero status could not be verified (' + phase + ', ' + reason + ').');
  }

  async function inspect() {
    // Apply a GET-only guard even if a shared metadata helper is later changed.
    const read = (origin, path, method='GET', body) => {
      if (method !== 'GET' || body !== undefined) throw Error('Status is GET only.');
      if (origin === rulesOrigin) {
        const recheck = phase.startsWith('recheck-');
        phase = path === releaseName ? (recheck ? 'recheck-release' : 'rules-release')
          : (recheck ? 'recheck-source' : 'rules-source');
      }
      return call(origin, path);
    };
    const active = await readActive(read);
    const rules = active.digest === release.rulesSha256 && active.filename==='firestore.rules'
      ? 'reviewed-candidate' : active.digest === release.baselineSha256 ? 'known-baseline' : 'different';
    const indexes = {};
    phase = 'index-manifest';
    const definitions = pinnedIndexes(readManifest);
    for (const target of definitions) {
      phase = target.fields[0].fieldPath === 'teamCodes' ? 'index-team' : 'index-affected';
      const matches = await findIndexes(read, target, collectionGroups + '-');
      const state = matches[0]?.state;
      indexes[target.fields[0].fieldPath] = matches.length===0 ? 'missing' :
        matches.length>1 ? 'ambiguous' : state==='READY' ? 'ready' : state==='CREATING' ? 'creating' : 'not-ready';
    }
    phase = 'recheck-release';
    const recheck = await readActive(read);
    if (recheck.name !== active.name || recheck.digest !== active.digest || recheck.filename !== active.filename)
      throw Error('Rules changed during status inspection; repeat the read.');
    return {rules,indexes};
  }
}

export async function printStatus(call, readManifest, print=console.log) {
  print(JSON.stringify(await readStatus(call, readManifest)));
}

export async function createIndexes(call, selection, {
  sleep=ms=>new Promise(r=>setTimeout(r,ms)), maxPolls=20, readManifest,
}={}) {
  const options = pinnedIndexes(readManifest);
  const target = options.find(x=>x.fields[0].fieldPath===selection);
  if (!target) throw Error('Unsupported index selector.');
  function check(matches) {
    if (matches.length > 1) throw Error('Multiple matching indexes; no changes attempted.');
    const match = matches[0];
    if (match && !['READY','CREATING'].includes(match.state)) throw Error('Matching index not READY or CREATING; use separate review.');
    return match;
  }
  const status = check(await findIndexes(call, target));
  if (status?.state === 'READY') return { status:'already-ready', index:status.name };
  let op;
  if (!status) {
    op = await call(fsOrigin, indexParent + '/indexes', 'POST', { queryScope:target.queryScope, fields:target.fields });
    if (typeof op.name !== 'string' || !op.name.startsWith(operationPrefix)) throw Error('Unexpected index operation; inspect live state before retrying.');
  }
  for(let i=0;i<maxPolls;i++) {
    if (op?.error) throw Error('Firestore index build operation failed; inspect live state.');
    const match = check(await findIndexes(call, target));
    if (match?.state === 'READY') return { status:'ready-verified', index:match.name };
    await sleep(8000);
    if (op && !op.done) op=await call(fsOrigin, op.name);
  }
  throw Error('Index build unverified at timeout. It may keep building; do not restart blindly.');
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const args=process.argv.slice(2);
    const status=args.join(' ')==='status';
    if((status ? process.env.SCOUTZERO_READS_ENABLED : process.env.SCOUTZERO_WRITES_ENABLED)!=='yes' || process.env.GITHUB_ACTIONS!=='true' || process.env.GITHUB_REPOSITORY_ID!=='997820257' || process.env.GITHUB_REF!=='refs/heads/main')
      throw Error('Production operation must run inside the approved ScoutZero main workflow.');
    if(status) {
      await printStatus(client(process.env.GOOGLE_ACCESS_TOKEN));
    } else if(args.join(' ')==='verify rules') {
      pinnedCandidate();
      console.log('Exact reviewed Rules reproduce.');
    } else if(args.join(' ')==='verify indexes') {
      pinnedIndexes();
      console.log('Exact reviewed index definitions verified.');
    } else {
    const call = client(process.env.GOOGLE_ACCESS_TOKEN);
    let result;
    if(args.join(' ')==='rules') result=await deployRules(call,process.env.SCOUTZERO_APPROVED_LIVE_RULESET);
    else if(args.length===2 && args[0]==='index') result=await createIndexes(call,args[1]);
    else throw Error('Unsupported operation.');
    console.log(JSON.stringify({status:result.status}));
    }
  } catch (e) {
    console.error(process.argv[2]==='status' ? (e instanceof StatusFailure ? e.message : 'ScoutZero status could not be verified (setup, verification).') :
      e.stderr ? 'Cannot reproduce the pinned Rules candidate.' : e.message);
    process.exitCode=1;
  }
}
