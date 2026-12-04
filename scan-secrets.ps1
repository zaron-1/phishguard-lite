# Reports only file:line for suspicious key-like literals. Never emits matched text.
$pattern = 'AQ\.[A-Za-z0-9_-]{10,}|AIza[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{16,}|sb_secret_[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{20,}'
$roots = @('src','scripts','public','.')
$seen = @{}
Get-ChildItem -Recurse -File -Force -Path '.' |
  Where-Object {
    $_.FullName -notmatch '\\node_modules\\' -and
    $_.FullName -notmatch '\\\.git\\' -and
    $_.FullName -notmatch '\\\.output\\' -and
    $_.FullName -notmatch '\\\.wrangler\\' -and
    $_.FullName -notmatch '\\scan-' -and
    $_.Name -ne '.env' -and
    $_.Name -ne '.dev.vars' -and
    $_.Extension -in @('.ts','.tsx','.js','.mjs','.json','.md','.html','.css','.txt','.yml','.yaml','.example','.ps1','.bat','.sh','.env.example')
  } | ForEach-Object {
    $file = $_
    Select-String -Path $file.FullName -Pattern $pattern -AllMatches -ErrorAction SilentlyContinue | ForEach-Object {
      $rel = $file.FullName.Substring((Get-Location).Path.Length + 1)
      "$rel : $($_.LineNumber)"
    }
  }
