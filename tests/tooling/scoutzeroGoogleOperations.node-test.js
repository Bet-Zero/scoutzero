import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deployRules, createIndexes, client, printStatus } from '../../ops/scoutzero-google/operations.mjs';
import { fetchApprovedArchive } from '../../ops/scoutzero-google/intake.mjs';

const pr='projects/scoutzero-bf1ae';
const releaseName=pr+'/releases/cloud.firestore';
const previous=pr+'/rulesets/existing-abcdef';
const next=pr+'/rulesets/new-foobar';
const baseline='// synthetic old Rules\n';
const approvedCandidate='// synthetic exact candidate\n';
const sha=data=>createHash('sha256').update(data).digest('hex');
const expectedRulesSha256=sha(approvedCandidate);
const syntheticOptions={
  loadCandidate:()=>approvedCandidate,
  pins:{baselineSha256:sha(baseline),rulesSha256:expectedRulesSha256},
};
const rules=(name,content)=>({name,source:{files:[{name:'firestore.rules',content}]}});
function rulesFake({ drift=false, lateDrift=false, already=false, uploadBad=false, oldFilename=false }={}) {
  let state=already?next:previous, candidate=already?approvedCandidate:undefined, gets=0;
  const writes=[];
  return {writes, call:async (base, path, method='GET', body)=>{
    assert.equal(base,'https://firebaserules.googleapis.com/v1/');
    if (method==='GET' && path===releaseName) {
      if (lateDrift && ++gets===2) state=pr+'/rulesets/drifted';
      return {name:releaseName,rulesetName:state};
    }
    if (method==='GET') {
      const result=rules(path,path===next?candidate:(drift||path!==previous?'bad':baseline));
      if(oldFilename && path!==next) result.source.files[0].name='firestore.owner-preview.rules';
      return result;
    }
    writes.push(method);
    if (method==='POST') {
      assert.equal(path,pr+'/rulesets');
      assert.equal(createHash('sha256').update(body.source.files[0].content).digest('hex'), expectedRulesSha256);
      candidate=uploadBad?'bad':body.source.files[0].content;
      return {name:next};
    }
    assert.equal(path,releaseName);
    assert.equal(body.updateMask,'rulesetName');
    state=body.release.rulesetName;
    return {name:path,rulesetName:state};
  }};
}
test('Rules worker checks both hashes and writes only pinned candidate and release', async ()=>{
  const f=rulesFake({oldFilename:true});
  assert.deepEqual(await deployRules(f.call,previous,syntheticOptions),{status:'activated-and-verified',ruleset:next,rollbackRuleset:previous});
  assert.deepEqual(f.writes,['POST','PATCH']);
});
test('Rules no-op, early drift, immutable stage mismatch and late drift', async ()=>{
  for (const [mode,writes] of [['already',[]],['drift',[]],['uploadBad',['POST']],['lateDrift',['POST']]]) {
    const f=rulesFake({[mode]:true});
    if(mode==='already') assert.equal((await deployRules(f.call,previous,syntheticOptions)).status,'already-active-exact-candidate');
    else await assert.rejects(deployRules(f.call,previous,syntheticOptions));
    assert.deepEqual(f.writes,writes);
  }
  const f=rulesFake();
  await assert.rejects(deployRules(f.call,'projects/other/rulesets/go',syntheticOptions));
  assert.deepEqual(f.writes,[]);
});
const idxParent=pr+'/databases/(default)/collectionGroups/events/indexes';
const idxOp=pr+'/databases/(default)/operations/mock';
const fields=[{fieldPath:'teamCodes',arrayConfig:'CONTAINS'},{fieldPath:'occurredAt',order:'DESCENDING'},{fieldPath:'__name__',order:'DESCENDING'}];
const readManifest=()=>JSON.stringify({indexes:[
  {collectionGroup:'events',queryScope:'COLLECTION',fields:fields.slice(0,2)},
  {collectionGroup:'events',queryScope:'COLLECTION',fields:[{fieldPath:'teamsAffected',arrayConfig:'CONTAINS'},{fieldPath:'timestamp',order:'DESCENDING'}]},
],fieldOverrides:[]});

test('index worker handles READY no-op, CREATING wait, and exact missing index',async()=>{
  for(const initial of ['READY','CREATING','MISSING']){
    let gets=0,posts=0;
    const result=await createIndexes(async (base,path,method='GET',body)=>{
      assert.equal(base,'https://firestore.googleapis.com/v1/');
      if(path===idxOp) return {name:idxOp,done:true};
      if(method==='POST'){
        posts++;
        assert.equal(path,idxParent);
        assert.deepEqual(body,{queryScope:'COLLECTION',fields:fields.slice(0,2)});
        return {name:idxOp};
      }
      assert.ok(path.startsWith(idxParent+'?pageSize='));
      if(++gets===1 && initial==='MISSING') return {};
      return {indexes:[{name:idxParent+'/mock',queryScope:'COLLECTION',fields,state:gets===1?initial:'READY'}]};
    },'teamCodes',{sleep:async()=>{},readManifest});
    assert.equal(posts,initial==='MISSING'?1:0);
    assert.ok(result.status.includes('ready'));
  }
});
test('index worker does not replace failed indexes or accept arbitrary selectors',async()=>{
  let writes=0;
  const call=async (base,path,method='GET')=>{
    if(method!=='GET') writes++;
    return {indexes:[{name:idxParent+'/mock',queryScope:'COLLECTION',fields,state:'NEEDS_REPAIR'}]};
  };
  await assert.rejects(createIndexes(call,'teamCodes',{readManifest}),/not READY/);
  await assert.rejects(createIndexes(call,'another-index',{readManifest}),/unsupported/i);
  assert.equal(writes,0);
});
test('client never follows redirects or exposes response bodies',async()=>{
  const call=client('mock-key',async (url,opts)=>{
    assert.equal(opts.redirect,'error'); assert.equal(opts.headers.Authorization,'Bearer mock-key');
    return new Response('do not print these bytes',{status:403});
  });
  await assert.rejects(call('https://firebaserules.googleapis.com/v1/',releaseName),err=>err.message.includes('403')&&!err.message.includes('these bytes'));
});
test('Linear intake pins issue/attachment/unsigned same-host and rejects wrong archive',async()=>{
  const id='11111111-0000-0000-0000-000000000001';
  await assert.rejects(fetchApprovedArchive('mock-key','not-a-guid',async()=>assert.fail('invalid ID must not use network')));
  for(const url of ['https://attacker.test/upload','https://uploads.linear.app/item?signature=secret','https://uploads.linear.app/item']) {
    let hits=0;
    await assert.rejects(fetchApprovedArchive('mock-key',id,async (address,opts)=>{
      assert.equal(opts.redirect,'error');
      assert.equal(opts.headers.Authorization,'mock-key');
      if(++hits===1){
        assert.equal(address,'https://api.linear.app/graphql');
        assert.equal(JSON.parse(opts.body).variables.id,id);
        return Response.json({data:{attachment:{id,url,issue:{identifier:'BZE-243'}}}});
      }
      assert.equal(address.href,'https://uploads.linear.app/item');
      return new Response('wrong-bytes');
    }));
    assert.equal(hits,url==='https://uploads.linear.app/item'?2:1);
  }
});

test('protection requires live sole owner approval, main only and no admin bypass',async()=>{
  const {checkProtection}=await import('../../ops/scoutzero-google/protection.mjs');
  const name='scoutzero-google-rules';
  const env={
    id:12,name,can_admins_bypass:false,
    deployment_branch_policy:{ protected_branches:false,custom_branch_policies:true },
    protection_rules:[{type:'required_reviewers',prevent_self_review:false,reviewers:[{type:'User',reviewer:{id:205859440}}]}],
  };
  const branch={total_count:1,branch_policies:[{name:'main',type:'branch'}]};
  const approval=[{state:'approved',user:{id:205859440},environments:[{name,id:12}]}];
  const governance=[
    {type:'pull_request'},{type:'non_fast_forward'},{type:'deletion'},
    {type:'required_status_checks',parameters:{required_status_checks:[{context:'PR Validation (Diff-based)',integration_id:15368}]}},
  ];
  const adapter=(...responses)=>{
    responses.unshift(governance);
    let i=0;
    return async path=>{ assert.equal(path,['/rules/branches/main','/environments/'+name,'/environments/'+name+'/deployment-branch-policies','/actions/runs/1234/approvals'][i]);return responses[i++]; };
  };
  assert.equal(await checkProtection('rules','1234','1',adapter(env,branch,approval)),name);
  for(const invalid of [
    [{...env,can_admins_bypass:true},branch,approval],
    [{...env,can_admins_bypass:undefined},branch,approval],
    [{...env,protection_rules:[{...env.protection_rules[0],prevent_self_review:true}]},branch,approval],
    [env,{...branch,branch_policies:[{name:'main',type:'tag'}]},approval],
    [env,branch,[]],
    [env,branch,[{...approval[0],user:{id:2}}]],
  ]) await assert.rejects(checkProtection('rules','1234','1',adapter(...invalid)));
  await assert.rejects(checkProtection('rules','1234','1',async path=>{
    assert.equal(path,'/rules/branches/main');
    return governance.map(r=>r.type!=='required_status_checks'?r:{...r,parameters:{required_status_checks:[{context:'PR Validation (Diff-based)',integration_id:999}]}});
  }),/Trusted main/);
  const readName='scoutzero-google-read';
  const readEnvironment={...env,name:readName,can_admins_bypass:undefined,protection_rules:[]};
  const readGate=async path=>{
    if(path==='/rules/branches/main')return governance;
    if(path==='/environments/'+readName)return readEnvironment;
    if(path==='/environments/'+readName+'/deployment-branch-policies') return branch;
    assert.fail('read lane must not request an approval');
  };
  assert.equal(await checkProtection('status','1234','1',readGate),readName);
  await assert.rejects(checkProtection('rules','1234','2',async()=>assert.fail('repeat must not check old reviews')));
});


test('status uses fixed GETs, verifies ready/missing and never emits Google names or source',async()=>{
  const out=[];
  await printStatus(async (base,path,method,body)=>{
    assert.equal(method,undefined);
    assert.equal(body,undefined);
    if (base==='https://firebaserules.googleapis.com/v1/') {
      if(path===releaseName)return {name:releaseName,rulesetName:previous};
      assert.equal(path,previous);
      return rules(previous,baseline);
    }
    assert.equal(base,'https://firestore.googleapis.com/v1/');
    const list = idxParent.replace('/events/', '/-/') + '?pageSize=100';
    const index = {name:idxParent+'/private-name',queryScope:'COLLECTION',fields,state:'READY'};
    if (path === list) return {
      indexes:[{...index, name:index.name.replace('/events/', '/elsewhere/')}],
      nextPageToken:'next page',
    };
    assert.equal(path, list + '&pageToken=next%20page');
    return {indexes:[index]};
  },readManifest,line=>out.push(line));
  assert.equal(out.length,1);
  assert.deepEqual(JSON.parse(out[0]),{rules:'different',indexes:{teamCodes:'ready',teamsAffected:'missing'}});
});

test('status diagnostics expose only the failed phase and bounded status', async () => {
  const http = status => client('fixture', async () => ({ok:false, status}));
  for (const [status, reason] of [[403, 'http-403'], [999, 'verification'], ['403 private', 'verification']]) {
    await assert.rejects(printStatus(http(status)), {
      message: `ScoutZero status could not be verified (rules-release, ${reason}).`,
    });
  }
  const active = {name:releaseName, rulesetName:previous};
  const ok = [active, rules(previous,baseline), {}, {}, active];
  const phases = ['rules-release','rules-source','index-team','index-affected','recheck-release','recheck-source'];
  for (const [i, phase] of phases.entries()) {
    let n = 0;
    await assert.rejects(printStatus(async () => {
      if (n === i) throw Error('private response fixture');
      return ok[n++];
    }, readManifest), {message:`ScoutZero status could not be verified (${phase}, verification).`});
  }
  await assert.rejects(printStatus(async (_, path) => path === releaseName ? active : rules(previous,baseline),
    () => { throw Error('private manifest path'); }), {
    message:'ScoutZero status could not be verified (index-manifest, verification).',
  });
});

test('strict owner request scope covers GitHub and native Codex, not automated review bot or edits',async()=>{
  const {selectOperation}=await import('../../ops/scoutzero-google/request.mjs');
  const owner={id:205859440,type:'User'};
  const fixture=(body='/scoutzero-google status', overrides={})=>({
    eventName:'issue_comment',ref:'refs/heads/main',requestThread:'693',
    event:{action:'created',repository:{id:997820257,default_branch:'main',owner},sender:owner,
      issue:{number:693,pull_request:{}},comment:{id:1234,body,user:owner},...overrides},
  });
  assert.equal(selectOperation(fixture()),'status');
  assert.equal(selectOperation(fixture('/scoutzero-google packages',{comment:{id:956,body:'/scoutzero-google packages',user:owner,performed_via_github_app:{id:1144995}}})),'packages');
  assert.equal(selectOperation(fixture('/scoutzero-google index-affected',{issue:{number:693}})),'index-affected');
  for(const invalid of [
    fixture('/scoutzero-google status ') ,fixture('/scoutzero-google status\n'),fixture('/scoutzero-google rules $(unsafe)'),
    fixture('/scoutzero-google rules',{action:'edited'}),fixture('/scoutzero-google rules',{issue:{number:688}}),
    fixture('/scoutzero-google rules',{sender:{id:199175422,type:'Bot'}}),
    fixture('/scoutzero-google rules',{comment:{id:1222,body:'/scoutzero-google rules',user:owner,performed_via_github_app:{id:99}}}),
    {...fixture(),ref:'refs/heads/other'}, {...fixture(),requestThread:''},
    {...fixture('/scoutzero-google status',{issue:{number:695}}),requestThread:' 695'},
  ]) assert.equal(selectOperation(invalid),'');
  assert.equal(selectOperation({...fixture('/scoutzero-google status',{issue:{number:695}}),requestThread:''}),'status');
  assert.equal(selectOperation({...fixture('',{inputs:{operation:'rules'}}),eventName:'workflow_dispatch'}),'rules');
});

test('status workflow can read deployment policy but has no GitHub write permission other than OIDC',()=>{
  const yaml=readFileSync(new URL('../../.github/workflows/scoutzero-google-operations-worker.yml',import.meta.url),'utf8');
  const permissions=yaml.split('\n  status:\n')[1].split('\n  rules:')[0].match(/\n    permissions:\n((?: {6}[^\n]+\n)+)/)[1];
  assert.deepEqual(permissions.trim().split('\n').map(line=>line.trim()).sort(),
    ['actions: read','contents: read','id-token: write']);
});
