# Run from the worktree root. Lexical counts are review leads, not duplicate counts.
$ErrorActionPreference = 'Stop'
$paths = git ls-files
if ($LASTEXITCODE) { throw 'Cannot enumerate tracked paths' }
$files = foreach ($path in $paths) {
  if ($path -notmatch '\.(ts|tsx|js|jsx|mjs|cjs|css|sql|vue|py|sh|html|yml|yaml|ps1)$') { continue }
  $source = [IO.File]::ReadAllText((Join-Path $PWD $path))
  [pscustomobject]@{
    path = $path
    lines = ($source -split "`n").Count
    nativeButton = ([regex]::Matches($source, '<button\b')).Count
    button = ([regex]::Matches($source, '<Button\b')).Count
    legacyClass = ([regex]::Matches($source, '\btc-btn(?!-)\b')).Count
    mantineRef = $source.Contains('@mantine/')
    settingsShell = $source.Contains('<SettingsShell')
  }
}
$scopes = [ordered]@{
  pages = '^web/src/pages/.*\.tsx$'
  ui = '^web/src/.*\.tsx$'
  worker = '^src/.*\.ts$'
  shared = '^shared/.*\.ts$'
  ops = '^ops/.*\.mjs$'
}
"HEAD=$(git rev-parse HEAD) tracked=$($paths.Count) scanned=$($files.Count)"
foreach ($scope in $scopes.GetEnumerator()) {
  $rows = @($files | Where-Object { $_.path -match $scope.Value -and $_.path -notmatch '\.(test|spec)\.|\.d\.ts$' })
  $summary = [ordered]@{
    scope = $scope.Key
    files = $rows.Count
    mantineRef = @($rows | Where-Object mantineRef).Count
    settingsShell = @($rows | Where-Object settingsShell).Count
    mixed = @($rows | Where-Object { $_.nativeButton -and $_.button }).Count
  }
  foreach ($field in @('lines','nativeButton','button','legacyClass')) {
    $summary[$field] = ($rows | Measure-Object -Property $field -Sum).Sum
  }
  $summary | ConvertTo-Json -Compress
  $rows | Sort-Object lines -Descending | Select-Object -First 5 path,lines,nativeButton,button | Format-Table
}
