$serverDir = 'C:\Users\PC\Desktop\phishguard\phishguard-lite\.output\server'
$files = Get-ChildItem -Path $serverDir -Recurse -File | Where-Object { $_.Name -like '*quiz*' -or $_.Name -like '*academy*' }
foreach ($f in $files) {
  $hasSpread = Select-String -Path $f.FullName -Pattern 'spreadBatchPositions' -Quiet
  $hasAtomic = Select-String -Path $f.FullName -Pattern 'ignoreDuplicates' -Quiet
  if ($hasSpread -or $hasAtomic) {
    Write-Output "$($f.Name): spread=$hasSpread atomic=$hasAtomic"
  }
}
