#!/usr/bin/env python3
"""Check a copy of the backup stack's dump brought back from elsewhere (an off-site copy restored on another machine).

Usage: python3 backup-check.py <folder>
<folder> is the restored dump folder (the one that holds `github/`) or its `github/` folder itself.

Same checks as the stack's monthly restore test, against the record the pass wrote in the copy (`github/checked.json`): each
mirror is sound (git fsck), its branches and tags are those the pass checked, every issue, pull request and release the pass saw
is there and its file holds it, every release file has its size, and the files of the settings and of the organization's rulesets are the ones the pass
wrote; a repository of the record whose folder is not in the copy fails if that pass saw anything in it. Reads only; needs git
and Python 3.7 or later, nothing else (no network).
Exit 0 when every repository is whole, 1 when one is not, 2 when the folder cannot be checked.
"""
import hashlib
import json
import os
import re
import subprocess
import sys

RECORD = 'checked.json'
GIT_ENV = dict(os.environ, GIT_TERMINAL_PROMPT='0', GIT_CONFIG_COUNT='1', GIT_CONFIG_KEY_0='safe.directory',
               GIT_CONFIG_VALUE_0='*', LANG='C')


def git(mirror, *args):
    return subprocess.run(['git', '-C', mirror] + list(args), env=GIT_ENV, capture_output=True, text=True)


def last_lines(text, n=2):
    return ' / '.join([l for l in text.strip().splitlines() if l.strip()][-n:])


def names(folder, pattern):
    try:
        return {e.name[:-5] if e.name.endswith('.json') else e.name
                for e in os.scandir(folder) if e.is_file() and re.search(pattern, e.name)}
    except OSError:
        return set()


def unreadable(repo, copy):
    """Items whose file is cut short, empty or another item's: a file carries its own number or tag."""
    parts = []
    for kind in ('issues', 'pulls', 'releases'):
        bad = []
        for item in copy[kind]:
            try:
                with open(os.path.join(repo, kind, item + '.json'), encoding='utf-8') as f:
                    x = json.load(f)
                found = x['tag_name'].replace('/', '__') if kind == 'releases' else str(x['number'])
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                found = None
            if found != item:
                bad.append(item)
        if bad:
            shown = ', '.join(('' if kind == 'releases' else '#') + b for b in sorted(bad)[:5]) + ('...' if len(bad) > 5 else '')
            parts.append('%d %s (%s)' % (len(bad), kind, shown))
    return ['empty or unreadable in the copy: ' + ', '.join(parts)] if parts else []


def check_mirror(mirror):
    lost = [d for d in ('objects', 'refs') if not os.path.isdir(os.path.join(mirror, d))]
    if lost and os.path.isfile(os.path.join(mirror, 'HEAD')):
        return ['the mirror lacks its folder(s) %s: the tool that copied it drops empty folders; create them, empty, '
                'and check again' % ', '.join(lost)]
    fsck = git(mirror, 'fsck', '--full', '--no-dangling')
    return [] if fsck.returncode == 0 else ['git fsck failed (%s)' % last_lines(fsck.stdout + fsck.stderr)]


def check_file(path, expected, what):
    if not expected:  # a record made before the settings were copied, or by a pass that could not read them
        return []
    try:
        with open(path, 'rb') as f:
            found = hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return ['%s missing from the copy' % what]
    return [] if found == expected else ['%s differ from what the pass wrote' % what]


def check_repository(root, name, rec):
    problems = []
    repo = os.path.join(root, 'repositories', name)
    mirror = os.path.join(repo, 'repository')
    expected = {ref: sha for ref, sha in list(rec.get('heads', [])) + list(rec.get('tags', []))
                if ref.startswith('refs/heads/') or ref.startswith('refs/tags/')}
    if not os.path.isdir(repo):
        seen = expected or any(rec.get(k) for k in ('issues', 'pulls', 'releases', 'assets'))
        return ['not in the restored copy'] if seen else []
    if not os.path.isdir(mirror):
        if expected:
            problems.append('no mirror of its branches and tags')
    else:
        problems += check_mirror(mirror)
        refs = git(mirror, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/tags')
        if refs.returncode != 0:
            problems.append('git for-each-ref failed (%s)' % last_lines(refs.stderr, 1))
        else:
            mine = dict(reversed(l.split(' ', 1)) for l in refs.stdout.splitlines() if l)
            missing = len([r for r in expected if r not in mine])
            extra = len([r for r in mine if r not in expected])
            moved = len([r for r in expected if r in mine and mine[r] != expected[r]])
            if missing or extra or moved:
                problems.append('branches and tags differ: %d missing, %d extra, %d moved' % (missing, extra, moved))
    copy = {'issues': names(os.path.join(repo, 'issues'), r'^\d+\.json$'),
            'pulls': names(os.path.join(repo, 'pulls'), r'^\d+\.json$'),
            'releases': names(os.path.join(repo, 'releases'), r'\.json$')}
    lack = ['%d %s' % (n, k) for k, n in ((k, len(set(rec.get(k, [])) - copy[k])) for k in copy) if n]
    if lack:
        problems.append('missing from the copy: ' + ', '.join(lack))
    problems += unreadable(repo, copy)
    absent = wrong = 0
    for a in rec.get('assets', []):
        path = os.path.join(repo, 'releases', a['release'], a['name'])
        if not os.path.isfile(path):
            absent += 1
        elif isinstance(a.get('size'), int) and os.path.getsize(path) != a['size']:
            wrong += 1
    if absent:
        problems.append('%d release file(s) missing from the copy' % absent)
    if wrong:
        problems.append('%d release file(s) of the wrong size' % wrong)
    return problems


def check_settings(root, name, record):
    return check_file(os.path.join(root, 'repositories', name, 'settings.json'), record.get('settings', {}).get(name), 'its settings')


def main(argv):
    if len(argv) != 2:
        print(__doc__.strip().splitlines()[2])
        return 2
    root = argv[1]
    if not os.path.isfile(os.path.join(root, RECORD)):
        root = os.path.join(root, 'github')
    try:
        with open(os.path.join(root, RECORD), encoding='utf-8') as f:
            record = json.load(f)
        repos = record['repositories']
        assert isinstance(repos, dict) and all(isinstance(r, dict) for r in repos.values())
    except (OSError, ValueError, KeyError, TypeError, AssertionError) as e:
        print('Cannot check: no readable record (%s) in %s or its github/ folder (%s). A pass writes it once it has gone '
              'through every repository: pick a backup version made after the end of a pass.' % (RECORD, argv[1], str(e) or 'unexpected form'))
        return 2
    try:
        subprocess.run(['git', '--version'], capture_output=True, check=True)
    except (OSError, subprocess.CalledProcessError):
        print('Cannot check: git is not installed (on a Mac: xcode-select --install).')
        return 2
    print('Copy made by the pass of %s: %d repositories recorded.' % (record.get('at', '?'), len(repos)))
    failed = 0
    for name in sorted(repos):
        rec = repos[name]
        problems = check_repository(root, name, rec) + check_settings(root, name, record)
        failed += bool(problems)
        print('%-4s %s%s' % ('FAIL' if problems else 'ok', rec.get('fullName', name),
                            ': ' + '; '.join(problems) if problems else ''))
    try:
        copied = sorted(e.name for e in os.scandir(os.path.join(root, 'repositories')) if e.is_dir() and e.name not in repos)
    except OSError:
        copied = []
    # Not checked by that pass (its copy failed that night): the mirror and the settings alone. One whose settings that pass wrote is
    # looked for even when its folder is gone.
    others = sorted(set(copied) | (set(record.get('settings', {})) - set(repos)))
    for name in others:
        mirror = os.path.join(root, 'repositories', name, 'repository')
        mirrored = os.path.isdir(mirror)
        problems = (check_mirror(mirror) if mirrored else []) + check_settings(root, name, record)
        failed += bool(problems)
        print('%-4s %s (not in the record: %s)%s' % ('FAIL' if problems else 'ok', name, 'git fsck only' if mirrored else 'no mirror',
                                                     ': ' + '; '.join(problems) if problems else ''))
    rulesets = check_file(os.path.join(root, 'organization-rulesets.json'), record.get('organizationRulesets'), "the organization's rulesets")
    for p in rulesets:
        print('FAIL %s' % p)
    total = len(repos) + len(others)
    print(('Whole: %d of %d repositories' % (total - failed, total) if failed else 'Whole: all %d repositories' % total)
          + (', not the organization\'s rulesets.' if rulesets else '.'))
    return 1 if failed or rulesets else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
