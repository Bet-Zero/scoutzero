"""Extract only two expected hashes from one preverified private archive."""
import hashlib
import os
import pathlib
import sys
import tarfile

PINS = {
    'financial.json': 'c636e3fbc31d2a096d8dff12734d44e696adc21c98d2478bd8b7d8ca54f349cc',
    'draft.json': '43d725448133c416b93af0d82529cb3f6c6021a01be07a6030b493987ffbf331',
}
MEMBERS = {'world-package-2026-12-05/financial-current-v5.json': 'financial.json', 'world-package-2026-12-05/draft-connected-v5.json': 'draft.json'}
ARCHIVE = '95309cfcce371fc8bed39472a2cb5d30779d51fa66b4a850ddd062697ffe8bdb'
LIMIT = 32 * 1024 * 1024

def extract(root):
    archive = root / 'recovery.tar.xz'
    if archive.stat().st_size > LIMIT or hashlib.sha256(archive.read_bytes()).hexdigest() != ARCHIVE:
        raise ValueError()
    matches = {}
    total = 0
    with tarfile.open(archive, mode='r|xz') as tar:
        for count, member in enumerate(tar, 1):
            total += member.size
            if count > 256 or total > 96 * 1024 * 1024 or member.size > LIMIT:
                raise ValueError()
            basename = MEMBERS.get(member.name)
            if basename is None:
                continue
            if basename in matches or not member.isfile() or member.sparse:
                raise ValueError()
            entry = tar.extractfile(member)
            if entry is None:
                raise ValueError()
            with entry:
                raw = entry.read(LIMIT + 1)
            if len(raw) != member.size or hashlib.sha256(raw).hexdigest() != PINS[basename]:
                raise ValueError()
            matches[basename] = raw
    if matches.keys() != PINS.keys():
        raise ValueError()
    for name, raw in matches.items():
        with (root / name).open('xb') as out:
            out.write(raw)

if __name__ == '__main__':
    try:
        if len(sys.argv) != 1 or os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('GITHUB_REPOSITORY_ID') != '997820257' or os.environ.get('GITHUB_REF') != 'refs/heads/main':
            raise ValueError()
        os.umask(0o077)
        extract(pathlib.Path(os.environ['RUNNER_TEMP']) / 'scoutzero-exact-package-intake')
        print('Both pinned private package digests verified.')
    except Exception:
        print('Private archive did not match the two exact releases. No private data logged.', file=sys.stderr)
        sys.exit(1)
