const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');

test('bootstrap selects new, reuse and verify without touching real profiles', {
  skip: process.platform !== 'win32' || spawnSync('pwsh', ['-NoProfile','-Command','exit']).status !== 0,
}, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'matas setup '));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  const dir = path.join(home, 'fake');
  fs.mkdirSync(dir);
  const script = path.join(home,'setup.ps1');
  fs.copyFileSync(require.resolve('../tools/setup.ps1'), script);
  fs.writeFileSync(path.join(dir,'codex.ps1'), 'exit 1');
  fs.writeFileSync(path.join(dir,'opencode.ps1'), [
    'if ($args -contains "--help") { Write-Output "--global";exit 0 }',
    '$entry = @{command=@($args[-2],$args[-1])}',
    '@{mcp=@{servers=@{"tinkercad-circuits"=$entry}}} | ConvertTo-Json -Depth 8 | Set-Content $env:OPENCODE_CONFIG',
    'exit 0',
  ].join('\n'));
  fs.writeFileSync(path.join(dir,'git.ps1'), [
    'if ($args[0] -ne "clone") { exit 1 }',
    'New-Item -ItemType Directory -Force "$($args[2])/mcp-server","$($args[2])/extension" | Out-Null',
    "Set-Content (Join-Path $args[2] 'package.json') '{\"name\":\"tinkercad-upgrade-for-matas-kids\"}'",
    'foreach ($f in "extension/manifest.json","mcp-server/index.cjs","mcp-server/shared.cjs") {New-Item -ItemType File (Join-Path $args[2] $f) | Out-Null}',
    'exit 0',
  ].join('\n'));
  const env = {USERPROFILE: home, HOME: home, LOCALAPPDATA: home, SystemRoot: process.env.SystemRoot,
    PATHEXT: '.EXE;.CMD;.BAT', PATH: dir + ';' + path.dirname(process.execPath), OPENCODE_CONFIG:path.join(home,'oc.json'), OPENCODE:'1'};
  const pwsh = spawnSync('pwsh', ['-NoProfile','-Command','(Get-Process -Id $PID).Path'], {encoding:'utf8'}).stdout.trim();
  const run = (...args) => {
    const r = spawnSync(pwsh, ['-NoProfile','-File',script,...args], {env, encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    return r.stdout;
  };
  assert.match(run(), /Client=opencode Mode=new/);
  assert.match(run(), /Mode=verify/);
  assert.match(run('-Client','codex','-Check'), /Mode=reuse/);
  assert.match(run('-ProfileName','3d','-Check'), /Mode=reuse/);
  fs.unlinkSync(env.OPENCODE_CONFIG);
  assert.match(run('-Check'), /Mode=reuse/);
});
