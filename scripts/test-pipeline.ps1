$ErrorActionPreference='Stop'
$app=Split-Path -Parent $PSScriptRoot
$dir=Join-Path $app ('production\test-'+[guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $dir | Out-Null
$env:NODE_ENV='production';$env:PORT='3189';$env:APP_URL='http://127.0.0.1:3189';$env:DATA_DIR=$dir;$env:STUDIO_ADMIN_PASSCODE=[guid]::NewGuid().ToString('N');$env:DRY_RUN_MODE='true'
$node=(Get-Command node.exe).Source;$tsx=Join-Path $app 'node_modules\tsx\dist\cli.mjs'
if(Get-NetTCPConnection -LocalPort 3189 -State Listen -ErrorAction SilentlyContinue){throw 'Test port occupied'}
$p=Start-Process -FilePath $node -ArgumentList ('"'+$tsx+'" server.ts') -WorkingDirectory $app -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dir 'server.log') -RedirectStandardError (Join-Path $dir 'server-error.log')
try {
 $base='http://127.0.0.1:3189';for($i=0;$i -lt 15;$i++){try{$h=Invoke-RestMethod "$base/api/health" -TimeoutSec 2;break}catch{Start-Sleep -Milliseconds 500}}
 if(!$h.ok){throw 'Test server not available.'};$head=@{Origin=$base};$login=Invoke-RestMethod -Uri "$base/api/studio-auth/login" -Method Post -Headers $head -ContentType 'application/json' -Body (@{passcode=$env:STUDIO_ADMIN_PASSCODE}|ConvertTo-Json)
 $head.Authorization='Bearer '+$login.token;$profile='profile_nadeem_says'
 $specs=@(
 @{profileId=$profile;title='Small steps, real change';lines=@('Choose one good habit.','Repeat it, even on difficult days.');duration=12;theme='reflection';caption='Small efforts become lasting habits.';hashtags='#NadeeMSays #Reflection'},
 @{profileId=$profile;title='A quiet kind of strength';lines=@('Listen before you answer.','Let patience protect your peace.');duration=12;theme='gold';caption='Patience is a quiet kind of strength.';hashtags='#NadeeMSays #PersonalGrowth'},
 @{profileId=$profile;title='Make room for progress';lines=@('You do not need perfection.','Start with the next useful step.');duration=12;theme='reflection';caption='A simple reminder for today.';hashtags='#NadeeMSays #Progress'})
 $import=Invoke-RestMethod -Uri "$base/api/production/import" -Method Post -Headers $head -ContentType 'application/json' -Body (@{items=$specs}|ConvertTo-Json -Depth 5)
 if($import.count -ne 3){throw 'Import count wrong'}
 $q=Invoke-RestMethod "$base/api/production/pipeline/$profile" -Headers $head
 $first=$q.items[0].id
 try{Invoke-RestMethod -Uri "$base/api/production/item/$first/render" -Method Post -Headers $head | Out-Null;throw 'Unapproved render unexpectedly succeeded'}catch{if($_.Exception.Message -match 'unexpectedly'){throw}}
 foreach($item in $q.items){Invoke-RestMethod -Uri "$base/api/production/item/$($item.id)/approve" -Method Post -Headers $head | Out-Null;Invoke-RestMethod -Uri "$base/api/production/item/$($item.id)/render" -Method Post -Headers $head | Out-Null;for($j=0;$j -lt 100;$j++){Start-Sleep -Seconds 1;$q=Invoke-RestMethod "$base/api/production/pipeline/$profile" -Headers $head;$row=$q.items|Where-Object id -eq $item.id;if($row.stage -in @('review','failed')){break}};if($row.stage -ne 'review'){throw "Render failed: $($row.error)"};Write-Output "$($row.spec.title): review ready, $($row.elapsed)s"}
 $q=Invoke-RestMethod "$base/api/production/pipeline/$profile" -Headers $head
 if($q.stats.review -ne 3){throw 'Review count wrong'}
 $q | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $dir 'demo-review.json') -Encoding utf8
 foreach($item in $q.items){$v=Invoke-WebRequest -UseBasicParsing -Uri ($base+$item.media_url) -TimeoutSec 8;if($v.StatusCode -ne 200){throw 'Preview unavailable'}}
 Invoke-RestMethod -Uri "$base/api/production/item/$first/final" -Method Post -Headers $head|Out-Null
 $post=Invoke-RestMethod -Uri "$base/api/posts/$($q.items[0].post_id)" -Headers $head
 if($post.post.status -ne 'approved' -or $post.post.publish_mode -ne 'dry_run'){throw 'Final gate did not work'}
 $planned=Invoke-RestMethod -Uri "$base/api/production/plan/$profile" -Method Post -Headers $head
 if($planned.count -ne 1){throw 'Planner failed' }
 $final=Invoke-RestMethod "$base/api/production/pipeline/$profile" -Headers $head
 if($final.stats.planned -ne 1 -or $final.stats.review -ne 2){throw 'Planner moved unapproved reel'}
 $final | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath (Join-Path $dir 'test-result.json') -Encoding utf8
 Write-Output "PASS: three previews; both approval gates; one local plan; no external publication. QA directory: $dir"
}finally{
 $l=Get-NetTCPConnection -LocalPort 3189 -State Listen -ErrorAction SilentlyContinue;if($l){$proc=Get-CimInstance Win32_Process -Filter "ProcessId=$($l.OwningProcess)";if($proc.CommandLine -match 'Social Production' -and $proc.CommandLine -match 'server.ts'){Stop-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue}}
 if(!$p.HasExited){Stop-Process -Id $p.Id -ErrorAction SilentlyContinue}
}

