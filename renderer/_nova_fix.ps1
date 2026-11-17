$ErrorActionPreference = 'Stop'
$root = 'D:\Projects\mo-gallery\emulsion-desktop-v3\frontend\src\pages\settings'
$fixes = @(
  @{ f='SettingsPane.tsx';              l=53;  v='ghost';   s='default' },
  @{ f='StorageTab.tsx';                l=732; v='ghost';   s='default' },
  @{ f='StorageTab.tsx';                l=912; v='ghost';   s='sm' },
  @{ f='EmbeddingVectorDetails.tsx';    l=178; v='ghost';   s='sm' },
  @{ f='EmbeddingVectorDetails.tsx';    l=367; v='ghost';   s='icon-xs' },
  @{ f='EmbeddingVectorDetails.tsx';    l=498; v='link';    s='sm' },
  @{ f='EmbeddingVectorDetails.tsx';    l=567; v='ghost';   s='icon-sm' },
  @{ f='LocalFaceSettings.tsx';         l=288; v='destructive'; s='sm' },
  @{ f='SiteTab.tsx';                   l=293; v='ghost';   s='icon-sm' },
  @{ f='WeChatBindingSection.tsx';      l=196; v='ghost';   s='xs' },
  @{ f='StorageTab.tsx';                l=1095; v='ghost';  s='icon-sm' },
  @{ f='StorageTab.tsx';                l=1096; v='ghost';  s='icon-sm' },
  @{ f='StorageTab.tsx';                l=1176; v='ghost'; s='icon-xs' },
  @{ f='StorageTab.tsx';                l=1188; v='ghost'; s='icon-xs' }
)
foreach ($fix in $fixes) {
  $path = Join-Path $root $fix.f
  $lines = Get-Content -LiteralPath $path
  $idx = $fix.l - 1
  $line = $lines[$idx]
  if ($line -notmatch '<Button\b') { Write-Output "SKIP $($fix.f):$($fix.l) not a Button"; continue }
  $new = $line -replace 'variant="[^"]*"', "variant=`"$($fix.v)`"" -replace 'size="[^"]*"', "size=`"$($fix.s)`""
  if ($new -eq $line) { Write-Output "NOCHANGE $($fix.f):$($fix.l)" } else { $lines[$idx] = $new; Set-Content -LiteralPath $path -Value ($lines -join "`r`n") -NoNewline; Write-Output "FIXED $($fix.f):$($fix.l) -> $($fix.v)/$($fix.s)" }
}
