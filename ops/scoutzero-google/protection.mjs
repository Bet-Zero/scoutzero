import { pathToFileURL } from 'node:url';

const repo='https://api.github.com/repos/Bet-Zero/scoutzero';
const owner=205859440;
const operationEnvironment={
  status:'scoutzero-google-read',
  rules:'scoutzero-google-rules',
  'index-team':'scoutzero-google-indexes',
  'index-affected':'scoutzero-google-indexes',
  packages:'scoutzero-google-packages',
};
export function assertMainRules(rules) {
  if (!Array.isArray(rules) ||
      !['pull_request','non_fast_forward','deletion'].every(type => rules.some(r=>r.type===type)) ||
      !rules.some(r=>r.type==='required_status_checks' &&
        r.parameters?.required_status_checks?.some(check =>
          check.context==='PR Validation (Diff-based)' && check.integration_id===15368)))
    throw Error('Trusted main must require PRs and exact GitHub Actions CI, and block force-push and deletion.');
}

export async function checkProtection(operation, runId, attempt, request) {
  const env=operationEnvironment[operation];
  if (!env || !/^[1-9][0-9]+$/.test(runId ?? '') || attempt!=='1')
    throw Error('Use a fresh run for an approved ScoutZero operation.');
  assertMainRules(await request('/rules/branches/main'));
  const path='/environments/'+env;
  const info=await request(path);
  const required=info?.protection_rules?.filter(r=>r.type==='required_reviewers');
  if (info?.name!==env || !Number.isSafeInteger(info.id) || (operation!=='status' && info.can_admins_bypass!==false) ||
      info.deployment_branch_policy?.custom_branch_policies!==true ||
      info.deployment_branch_policy?.protected_branches!==false ||
      !Array.isArray(required) ||
      (operation==='status' ? required.length!==0 || info.protection_rules.some(r=>r.type==='wait_timer') :
        (required.length!==1 || required[0].prevent_self_review!==false || required[0].reviewers?.length!==1 || required[0].reviewers[0].type!=='User' ||
         required[0].reviewers[0].reviewer?.id!==owner)))
    throw Error('Protected GitHub environment policy is missing or changed.');
  const list=await request(path+'/deployment-branch-policies');
  if (list?.total_count!==1 || list.branch_policies?.length!==1 ||
      list.branch_policies[0].name!=='main' || list.branch_policies[0].type!=='branch')
    throw Error('Protected GitHub environment must allow only the main branch.');
  if (operation==='status') return env;
  const reviews=await request('/actions/runs/'+runId+'/approvals');
  if (!Array.isArray(reviews) || !reviews.some(r=>r.state==='approved' && r.user?.id===owner &&
       r.environments?.some(e=>e.id===info.id && e.name===env)))
    throw Error('No explicit owner approval was visible for this run environment.');
  return env;
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const operation=process.argv[2];
    const enabled=operation==='status' ? process.env.SCOUTZERO_READS_ENABLED : process.env.SCOUTZERO_WRITES_ENABLED;
    if (enabled!=='yes' || process.env.GITHUB_ACTIONS!=='true' ||
         process.env.GITHUB_REPOSITORY_ID!=='997820257' || process.env.GITHUB_REF!=='refs/heads/main' ||
         !process.env.GH_TOKEN || process.argv.length!==3)
      throw Error('No approved production workflow context.');
    await checkProtection(operation,process.env.GITHUB_RUN_ID,process.env.GITHUB_RUN_ATTEMPT,async route=>{
      try {
        const res=await fetch(repo+route,{redirect:'error',signal:AbortSignal.timeout(10_000),headers:{
          Accept:'application/vnd.github+json',Authorization:'Bearer '+process.env.GH_TOKEN,'X-GitHub-Api-Version':'2022-11-28',
        }});
        if(!res.ok) throw Error();
        return await res.json();
      }catch { throw Error('Could not verify live GitHub protection and owner approval.'); }
    });
    console.log(operation==='status' ? 'Live GitHub read environment verified.' :
      'Live GitHub protection and this run’s owner approval verified.');
  } catch(error){ console.error(error.message); process.exitCode=1; }
}
