"""Render the CLI release installers from the complete set of CI builds."""
from hashlib import sha256
from pathlib import Path
import re
import sys
import tomllib

here = Path(__file__).resolve().parent
tag, directory = sys.argv[1:]
version = tomllib.loads((here.parent / 'Cargo.toml').read_text())['package']['version']
if tag != 'cli-v' + version or not re.fullmatch(r'cli-v[0-9]+[.][0-9]+[.][0-9]+', tag):
    raise SystemExit('CLI tag must match Cargo.toml')
out = Path(directory)
values = {'tag': tag}
for system in ('linux', 'macos', 'windows'):
    for arch in ('aarch64', 'x86_64'):
        key = f'{system}-{arch}'
        exe = out / ('desuwa-box-' + key + ('.exe' if system == 'windows' else ''))
        data = exe.read_bytes()
        if not data:
            raise SystemExit(f'Empty executable: {exe}')
        values[key] = sha256(data).hexdigest()
for name in ('install.sh', 'install.ps1'):
    script = (here / name).read_text()
    for key, value in values.items():
        script = script.replace(f'@{key}@', value)
    if '@' in script:
        raise SystemExit(f'Unresolved placeholder in {name}')
    (out / name).write_text(script)
