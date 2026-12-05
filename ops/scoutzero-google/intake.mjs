import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ARCHIVE_HASH = '76cd2c075d30bcf303bff35f8e883ee5e364cd84e17d581e1d4bbffb27f96802';
const LIMIT = 32 * 1024 * 1024;

async function bounded(response, limit) {
  if (!response.ok || !response.body) throw Error('Private intake could not read approved source.');
  const reader = response.body.getReader(), chunks=[];
  let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.length;
      if (size>limit) throw Error('Private intake exceeded size limit.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  return Buffer.concat(chunks,size);
}

export async function fetchApprovedArchive(key, attachmentId, fetcher=fetch) {
  if (!key || /[\r\n]/.test(key)) throw Error('A protected Linear read credential is required.');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(attachmentId ?? ''))
    throw Error('A protected Linear attachment GUID is required.');
  const meta = await fetcher('https://api.linear.app/graphql', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{ Authorization:key, 'Content-Type':'application/json' },
    body:JSON.stringify({query:'query ScoutZeroApprovedArchive($id: String!) { attachment(id: $id) { id url issue { identifier } } }',variables:{id:attachmentId}})
  });
  const result=JSON.parse(await bounded(meta, 128*1024));
  const item=result.data?.attachment;
  if (result.errors || item?.id!==attachmentId || item.issue?.identifier!=='BZE-243') throw Error('Pinned Linear attachment could not be proven.');
  const url=new URL(item.url);
  if (url.origin!=='https://uploads.linear.app' || url.username || url.password || url.port || url.search || url.hash)
    throw Error('Private intake refuses redirects, signed links, and other hosts.');
  const file=await fetcher(url, { redirect:'error',signal:AbortSignal.timeout(45000),headers:{ Authorization:key } });
  const bytes=await bounded(file,LIMIT);
  if (createHash('sha256').update(bytes).digest('hex')!==ARCHIVE_HASH) throw Error('Pinned recovery archive digest mismatch.');
  return bytes;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    if (process.env.SCOUTZERO_WRITES_ENABLED!=='yes' || process.env.GITHUB_ACTIONS!=='true' || process.env.GITHUB_REPOSITORY_ID!=='997820257' || process.env.GITHUB_REF!=='refs/heads/main' || process.argv.length!==2 || !process.env.RUNNER_TEMP)
      throw Error();
    const bytes=await fetchApprovedArchive(process.env.LINEAR_READ_KEY, process.env.SCOUTZERO_LINEAR_ATTACHMENT_ID);
    writeFileSync(process.env.RUNNER_TEMP+'/scoutzero-exact-package-intake/recovery.tar.xz',bytes,{mode:0o600,flag:'wx'});
    console.log('Pinned private package archive verified.');
  } catch {
    console.error('Pinned private package intake failed. No package bytes, private URL or underlying error was logged.');
    process.exitCode=1;
  }
}
