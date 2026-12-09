param(
    [Parameter(Mandatory)] [string] $Server,
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_.-]*$')] [string] $Container = 'forwardbot'
)

$ErrorActionPreference = 'Stop'
if ($Server -notmatch '^[a-zA-Z0-9_.-]+@[a-zA-Z0-9][a-zA-Z0-9.-]*$') {
    throw 'Use the SSH destination in user@host form.'
}
$output = Join-Path $PSScriptRoot '../data/forwardbot-production.json'
if (Test-Path -LiteralPath $output) { throw "Snapshot already exists at $output" }

# Run inside the existing container, using its settings and its Python interpreter.
$snapshot = @'
import json
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

source = Path(os.getenv('DATABASE_PATH', 'data/bot.sqlite3')).resolve()
admin_id = int(os.environ['ADMIN_ID'])
target = os.environ['TARGET_CHANNEL_ID'].strip()
bot_id = int(os.environ['BOT_TOKEN'].split(':', 1)[0])

with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as db:
    with tempfile.NamedTemporaryFile(dir=source.parent, prefix='pre-serverless-',
                                     suffix='.sqlite3', delete=False) as file:
        backup = Path(file.name)
    with closing(sqlite3.connect(backup)) as saved:
        db.backup(saved)
        saved.row_factory = sqlite3.Row
        rows = [dict(row) for row in saved.execute(
            'SELECT chat_id, chat_title, is_whitelisted, updated_at FROM tracked_chats ORDER BY chat_id'
        )]

print(json.dumps({'adminId': admin_id, 'targetChannel': target, 'botId': bot_id,
                  'backup': str(backup), 'rows': rows}, ensure_ascii=True))
'@
$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($snapshot))
$remote = "printf %s '$encoded' | base64 -d | docker exec -i '$Container' python -"
$lines = & ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password,keyboard-interactive $Server $remote
if ($LASTEXITCODE -ne 0) { throw 'Production snapshot failed.' }
$json = $lines -join "`n"
$data = $json | ConvertFrom-Json
if ($null -eq $data.rows -or !$data.adminId -or !$data.targetChannel -or !$data.botId) {
    throw 'Production snapshot is incomplete.'
}
[void][IO.Directory]::CreateDirectory((Split-Path -Parent $output))
$file = [IO.File]::Open($output, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $file.Write($bytes, 0, $bytes.Length)
} finally {
    $file.Dispose()
}
Write-Output "Snapshot saved to $output. SQLite backup in container: $($data.backup)."
