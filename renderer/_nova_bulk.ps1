$ErrorActionPreference = 'Stop'
$root = 'D:\Projects\mo-gallery\emulsion-desktop-v3\frontend\src\pages\settings'

$buttonFiles = @(
  'ArticleWorkspaceSection.tsx','CacheTab.tsx','EmbeddingBackendSection.tsx','EmbeddingVectorDetails.tsx',
  'LibraryPersonalizationTab.tsx','LocalEmbeddingSettings.tsx','LocalFaceSettings.tsx','LocalLibraryBackupSection.tsx',
  'LocalLibraryTab.tsx','MenuBarTab.tsx','SettingsPane.tsx','SiteTab.tsx','StorageTab.tsx','WeChatBindingSection.tsx'
)

$evaluator = {
  param($m)
  $attrs = $m.Groups[1].Value
  $v = 'outline'; $s = 'sm'
  if ($attrs -match 'btnPrimary') { $v = 'default' }
  elseif ($attrs -match 'btnOutline') { $v = 'outline' }
  elseif ($attrs -match 'w-full' -or $attrs -match 'text-left') { $v = 'ghost'; $s = 'default' }
  elseif ($attrs -match 'justify-center') { $v = 'ghost'; $s = 'icon-sm' }
  '<Button variant="' + $v + '" size="' + $s + '"' + $attrs + '>'
}

Get-ChildItem -Path $root -Recurse -Include *.tsx | ForEach-Object {
  $path = $_.FullName
  $raw = Get-Content -Raw -LiteralPath $path
  $orig = $raw

  $lines = $raw -split "`n"
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -notmatch '<input\b') { continue }
    $last = [Math]::Min($i + 6, $lines.Count - 1)
    $window = ($lines[$i..$last] -join "`n")
    if ($window -match 'type="checkbox"' -or $window -match 'type="range"' -or $window -match 'type="file"' -or $window -match 'appearance-switch' -or $window -match 'role="switch"') { continue }
    $lines[$i] = $lines[$i] -replace '<input\b', '<Input'
  }
  $raw = $lines -join "`n"
  $raw = $raw -replace '<textarea\b', '<Textarea'
  $raw = $raw -replace '</textarea>', '</Textarea>'

  if ($buttonFiles -contains $_.Name) {
    $raw = [regex]::Replace($raw, '<button\b([^>]*?)>', $evaluator, 'Singleline')
    $raw = $raw -replace '</button>', '</Button>'
  }

  if ($raw -ne $orig) {
    $patterns = @()
    if ($raw -match '<Input\b' -and $raw -notmatch "components/ui/input'") { $patterns += "import { Input } from '@/components/ui/input'" }
    if ($raw -match '<Textarea\b' -and $raw -notmatch "components/ui/textarea'") { $patterns += "import { Textarea } from '@/components/ui/textarea'" }
    if ($buttonFiles -contains $_.Name -and $raw -match '<Button\b' -and $raw -notmatch "components/ui/button'") { $patterns += "import { Button } from '@/components/ui/button'" }
    if ($patterns.Count -gt 0) {
      $block = ($patterns -join "`r`n") + "`r`n"
      $rx = [regex]'(?m)^(import [^\r\n]*(?:\r?\n))'
      $raw = $rx.Replace($raw, { param($m) $m.Groups[1].Value + $block }, 1)
    }
    Set-Content -LiteralPath $path -Value $raw -NoNewline
  }
  Write-Output ("{0,-38} Input={1} Button={2} changed={3}" -f $_.Name,
    ([regex]::Matches($raw, '<Input\b')).Count, ([regex]::Matches($raw, '<Button\b')).Count, ($raw -ne $orig))
}
