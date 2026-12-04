$names = @()
Get-ChildItem -Recurse -File -Path 'src','scripts' -Include '*.ts','*.tsx','*.mjs','*.js' | ForEach-Object {
  $file = $_
  Select-String -Path $file.FullName -Pattern 'process\.env\.([A-Za-z_][A-Za-z0-9_]*)' -AllMatches | ForEach-Object {
    $_.Matches | ForEach-Object { $names += $_.Groups[1].Value }
  }
  Select-String -Path $file.FullName -Pattern '(?:env|getEnv)\(\s*["'']([A-Z][A-Z0-9_]+)["'']' -AllMatches | ForEach-Object {
    $_.Matches | ForEach-Object { $names += $_.Groups[1].Value }
  }
}
# Names declared in the preview env script (SERVER_KEYS / VITE keys)
$names += @('OPENAI_API_KEY','OPENAI_BASE_URL','OPENAI_MODEL','AI_MODEL','AI_TTS_MODEL','AI_TTS_VOICE','LOVABLE_API_KEY','GOOGLE_SAFE_BROWSING_API_KEY','GEMINI_API_KEY','SUPABASE_PROJECT_ID','VITE_SUPABASE_PROJECT_ID','VITE_SUPABASE_PUBLISHABLE_KEY','VITE_SUPABASE_URL','SAFE_BROWSING_API_KEY','URLHAUS_AUTH_KEY','URLHAUS_API_KEY','GEMINI_BASE_URL','GOOGLE_GENERATIVE_AI_API_KEY')
($names | Where-Object { $_ -ne 'X' } | Sort-Object -Unique) -join "`n"
