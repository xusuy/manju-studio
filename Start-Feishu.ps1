# 本机启动。-Check 仅诊断，不读取应用凭据，不切换服务。
[CmdletBinding()]
param([switch]$Check,[switch]$TestCard,[ValidatePattern('^[0-9A-Fa-f]{6}$')][string]$ResumeTestCard,[switch]$BlockDrill,[switch]$TextDrill,[ValidatePattern('^[a-f0-9]{32}$')][string]$VideoTrial)
if ($VideoTrial -and ($TestCard -or $BlockDrill -or $TextDrill -or $ResumeTestCard)) { throw '试审必须单独启动。' }
if ($VideoTrial -and -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot ".data/feishu/video-trial-$VideoTrial.json") -PathType Leaf)) { throw '缺少视频试审清单。' }
if ($TextDrill -and ($TestCard -or $ResumeTestCard -or $BlockDrill)) { throw '文本返修联调必须单独启动。' }
$sendingProbe = $TestCard -or $BlockDrill -or $TextDrill
if ($BlockDrill -and ($TestCard -or $ResumeTestCard)) { throw '阻塞演练必须单独启动。' }
if ($TestCard -and $ResumeTestCard) { throw '发卡与恢复原卡不能同时使用。' }
$ErrorActionPreference = 'Stop'
$entry = Join-Path $PSScriptRoot 'server/dist/index.js'
if (-not (Test-Path -LiteralPath $entry)) { throw '缺少服务端构建，请先运行 npm run build。' }
$nodePath = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$port = if ($env:PORT) { [int]$env:PORT } else { 3817 }
if ($port -lt 1 -or $port -gt 65535) { throw 'PORT 超出范围。' }
$baseUrl = "http://127.0.0.1:$port"

function ConvertFrom-StudioFeishuLines([string[]]$Lines) {
    # Treat values as data. Never evaluate expressions or import unrelated variables.
    $fields = @{}
    foreach ($row in $Lines) {
        if ($row -cnotmatch '^\s*(?:export\s+)?(MANJU_FEISHU_(?:APP_ID|APP_SECRET|OPEN_ID|TENANT_KEY))\s*=(.*)$') { continue }
        $key = $Matches[1]
        $value = $Matches[2].Trim()
        if ($fields.ContainsKey($key)) { throw "飞书配置项 $key 重复，请检查本机环境文件。" }
        if ($value -match '^"([^"]*)"\s*(?:#.*)?$' -or $value -match "^'([^']*)'\s*(?:#.*)?$") {
            $value = $Matches[1].Trim()
        } elseif ($value.StartsWith('"') -or $value.StartsWith("'")) {
            throw "飞书配置项 $key 引号不完整。"
        } else {
            $value = ($value -replace '\s+#.*$', '').Trim()
        }
        $fields[$key] = $value
    }
    if ($fields.Count) {
        foreach ($key in 'MANJU_FEISHU_APP_ID','MANJU_FEISHU_OPEN_ID','MANJU_FEISHU_TENANT_KEY','MANJU_FEISHU_APP_SECRET') {
            if ([string]::IsNullOrWhiteSpace($fields[$key])) { throw "请在同一份环境文件中补全 $key 后再启动。" }
        }
    }
    return $fields
}

function Read-StudioFeishuConfig {
    $file = Join-Path $PSScriptRoot '.env'
    if (-not [IO.File]::Exists($file)) { return @{} }
    $fields = ConvertFrom-StudioFeishuLines ([IO.File]::ReadAllLines($file,[Text.Encoding]::UTF8))
    if ($fields.Count) { Write-Host '已从项目根目录 .env 载入飞书配置。' }
    return $fields
}

function Confirm-StudioTestReceipt($Environment,[string]$Code) {
    # 与服务端相同的绑定目录。只核对当前配置，绝不枚举其他账号。
    $binding = @($Environment['MANJU_FEISHU_APP_ID'], $Environment['MANJU_FEISHU_TENANT_KEY'], $Environment['MANJU_FEISHU_OPEN_ID'])
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $binding -Compress))
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $folder = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').Substring(0,24).ToLowerInvariant() }
    finally { $sha.Dispose() }
    $dataRoot = if ($env:MANJU_DATA_ROOT) { [IO.Path]::Combine($PSScriptRoot,$env:MANJU_DATA_ROOT) } else { Join-Path $PSScriptRoot '.data' }
    try {
        $record = [IO.File]::ReadAllText((Join-Path $dataRoot "feishu\$folder\test-card.json")) | ConvertFrom-Json
        $age = ([DateTime]::UtcNow - ([datetime]$record.at).ToUniversalTime()).TotalSeconds
        if ($record.state -ceq 'waiting' -and $record.id -cmatch '^[a-f0-9]{32}$' -and
            $record.id.Substring(0,6) -eq $Code -and $record.message -and $record.chat -and $age -ge 0 -and $age -lt 3600) { return }
    } catch { }
    throw '当前配置没有匹配且有效的待点击回执，未切换服务。'
}

function Get-StudioListener {
    $listeners = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter "LocalPort=$port AND State=2" |
        Where-Object { $_.LocalAddress -in '127.0.0.1','0.0.0.0','::' })
    if ($listeners.Count -gt 1) { throw "端口 $port 有多个监听进程，已保留现场。" }
    if ($listeners.Count) { return $listeners[0] }
}

function Read-StudioApi([string]$Path) {
    $response = Invoke-RestMethod -Uri "$baseUrl/api/$Path" -Method Get -TimeoutSec 8 -MaximumRedirection 0
    if ($response.ok -ne $true -or $null -eq $response.data) { throw '无法核对本机服务状态，已取消切换。' }
    return $response.data
}

function Confirm-StudioIdle {
    $projects = @(Read-StudioApi 'projects')
    foreach ($project in $projects) {
        if (-not $project.projectId) { throw '无法核对项目，已取消切换。' }
        $id = [Uri]::EscapeDataString($project.projectId)
        $state = Read-StudioApi "projects/$id/autopilot"
        if ($state.autopilot.status -notin 'idle','completed' -or
            $null -eq $state.activeTasks -or $null -eq $state.queuedTasks -or $null -eq $state.interruptedRuns -or
            $state.activeTasks.Count -or $state.queuedTasks.Count -or $state.interruptedRuns.Count) {
            throw "任务大厅有未结束的批次、排队或待恢复任务。请先在 $baseUrl/ 处理，当前服务保持运行。"
        }
        foreach ($slot in 'text','image','video','postEdit','ledger') {
            if ($state.slots.$slot.used -ne 0) { throw '生产槽位未空闲或无法核对，当前服务保持运行。' }
        }
        foreach ($item in $state.autopilot.reservations.PSObject.Properties) {
            if ($item.Value.status -in 'reserved','uncertain') { throw '仍有视频订单待核对，当前服务保持运行。' }
        }
    }
}

function Get-StudioStartupState {
    $listener = Get-StudioListener
    if (-not $listener) { return @{ Mode='Free' } }
    $ownerId = $listener.OwningProcess
    $unknown = "端口 $port 已由进程 $ownerId 监听，无法确认是本项目开发后端，未停止任何进程。"
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId"
    if ($listener.LocalAddress -ne '127.0.0.1' -or $owner.ExecutablePath -ne $nodePath) { throw $unknown }
    $tsx = Join-Path $PSScriptRoot 'node_modules\tsx\dist'
    $dev = $owner.CommandLine -match ([regex]::Escape((Join-Path $tsx 'preflight.cjs')) + '"?\s+--import\s+') -and
           $owner.CommandLine -match '\s+"?src[/\\]index\.ts"?\s*$'
    $built = $owner.CommandLine -match '\s+"?server[/\\]dist[/\\]index\.js"?(\s+--(?:test-feishu-card|feishu-video-trial\s+[a-f0-9]{32}|feishu-(block|text)-drill|resume-feishu-test\s+[a-f0-9]{6}))?\s*$'
    if (-not ($dev -or $built)) { throw $unknown }
    $health = Read-StudioApi 'health'
    $workspace = if ($env:MANJU_WORKSPACE_ROOT) { [IO.Path]::GetFullPath($env:MANJU_WORKSPACE_ROOT) } else { Split-Path $PSScriptRoot -Parent }
    if ($health.status -ne 'ok' -or $health.workspaceRoot -ne $workspace) { throw $unknown }
    $bridge = Read-StudioApi 'feishu/status'
    $retryRejected = $TestCard -and $bridge.test.state -eq 'failed' -and $bridge.test.errorCode -eq 99992351
    $resumeWaiting = $ResumeTestCard -and $bridge.test.state -eq 'waiting' -and $bridge.test.code -eq $ResumeTestCard
    $afterProbe = $BlockDrill -and $bridge.test.state -eq 'received' -and -not $bridge.test.drill -and
        $owner.CommandLine -match '\s--(?:test-feishu-card|resume-feishu-test\s+[a-f0-9]{6})\s*$'
    $afterBlock = $TextDrill -and $bridge.test.state -eq 'received' -and $bridge.test.drill -eq 'completed' -and
        $owner.CommandLine -match '\s--feishu-block-drill\s*$'
    if (($VideoTrial -or $retryRejected -or $resumeWaiting -or $afterProbe -or $afterBlock) -and $built -and $bridge.state -eq 'online' -and $bridge.pending -eq 0) {
        $launcher = Get-CimInstance Win32_Process -Filter "ProcessId=$($owner.ParentProcessId)"
        if ($launcher.Name -notin 'pwsh.exe','powershell.exe') { throw $unknown }
        if (-not $launcher.CommandLine.Contains((Join-Path $PSScriptRoot 'Start-Feishu.ps1'))) {
            # 相对路径启动时，必须由该后端的唯一飞书子进程提供精确的绝对项目路径。
            $workerPath = [regex]::Escape((Join-Path $PSScriptRoot 'server\dist\agents\feishuWorker.js'))
            $workers = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$ownerId" |
                Where-Object { $_.ExecutablePath -eq $nodePath -and $_.CommandLine -match ('\s+"?' + $workerPath + '"?\s*$') })
            if ($workers.Count -ne 1 -or $launcher.CommandLine -notmatch '\.[/\\]Start-Feishu\.ps1(?:\s+-(TestCard|BlockDrill|TextDrill|VideoTrial\s+[a-f0-9]{32}|ResumeTestCard\s+[a-f0-9]{6}))?\s*$') { throw $unknown }
        }
        Confirm-StudioIdle
        return @{ Mode='Correct'; Server=$ownerId; ServerAt=$owner.CreationDate; Watcher=$launcher.ProcessId; WatcherAt=$launcher.CreationDate }
    }
    if ($bridge.state -in 'online','connecting','degraded') {
        return @{ Mode='Existing'; State=$bridge.state }
    }
    if (-not $dev -or $port -ne 3817 -or $bridge.state -ne 'offline' -or $bridge.pending -ne 0) {
        throw "本机服务已在 $baseUrl/ 运行，飞书状态 $($bridge.state)。请从原终端关闭该服务后再试。"
    }
    $watcher = Get-CimInstance Win32_Process -Filter "ProcessId=$($owner.ParentProcessId)"
    if ($watcher.ExecutablePath -ne $nodePath -or $watcher.CommandLine -notmatch '^\s*(?:"[^"]+"|\S+)\s+"([^"]+)"\s+watch\s+src[/\\]index\.ts\s*$' -or
        [IO.Path]::GetFullPath($Matches[1]) -ne (Join-Path $tsx 'cli.mjs')) { throw $unknown }
    Confirm-StudioIdle
    return @{ Mode='Dev'; Server=$ownerId; Watcher=$watcher.ProcessId; ServerAt=$owner.CreationDate; WatcherAt=$watcher.CreationDate }
}

function Switch-StudioBackend($Before) {
    # 先取得对应的进程句柄，然后重查身份、任务状态和监听端口，避免误用旧 PID。
    if ($Before.Mode -in 'Dev','Correct') {
        if ($Before.Mode -eq 'Dev') {
            $watch = Get-Process -Id $Before.Watcher
            $null = $watch.Handle
        }
        $serverProcess = Get-Process -Id $Before.Server
        $null = $serverProcess.Handle
    }
    $current = Get-StudioStartupState
    foreach ($field in 'Mode','Server','Watcher','ServerAt','WatcherAt') {
        if ($current[$field] -ne $Before[$field]) { throw '输入期间服务已变化，未执行切换，请重新运行启动器。' }
    }
    if ($current.Mode -in 'Dev','Correct') {
        if (($current.Mode -eq 'Dev' -and $watch.HasExited) -or $serverProcess.HasExited -or (Get-StudioListener).OwningProcess -ne $Before.Server) {
            throw '开发后端已变化，未执行切换。'
        }
        # 只切换本项目的 tsx 监听器与空闲后端。保留 Vite、npm 和其他 Node 进程。
        if ($current.Mode -eq 'Dev') {
            $watch.Kill()
            if (-not $watch.WaitForExit(3000)) { throw '开发监听器未退出，已取消启动。' }
        }
        if (-not $serverProcess.HasExited) { $serverProcess.Kill() }
        if (-not $serverProcess.WaitForExit(3000)) { throw '开发后端未退出，已取消启动。' }
    }
    if (Get-StudioListener) { throw "端口 $port 仍在使用，已取消启动。" }
}

$before = Get-StudioStartupState
if (($VideoTrial -or $BlockDrill -or $TextDrill) -and $before.Mode -notin 'Correct','Free') { throw '请先确认先前联调已完成，未切换服务或发送。' }
if ($ResumeTestCard -and $before.Mode -notin 'Correct','Free') { throw '当前服务没有匹配的待点击测试卡，未切换。' }
if ($before.Mode -eq 'Existing') {
    Write-Host "飞书服务已启动，状态 $($before.State)。无需重复启动。$baseUrl/"
    return
}
if ($before.Mode -eq 'Dev') {
    Write-Host "检测到本项目空闲的开发后端（端口 $port，进程 $($before.Server)）。"
    Write-Host '输入完整配置后将切换开发后端，保留 3818 网页。切换期间请勿提交新任务。'
 } elseif ($VideoTrial) {
    Write-Host '视频试审只发送已有素材并记录测试意见，不调用生成、估价或调度。'
} elseif ($TextDrill) {
    Write-Host '仅发送一张文本返修卡。本人点击推荐项后才调用 DSH WorkBuddy 专用免费型号。'
} elseif ($BlockDrill) {
    Write-Host '将切换至隔离阻塞演练，仅发一张卡。'
} elseif ($ResumeTestCard) {
    Write-Host "只恢复原测试卡 $ResumeTestCard，不发新卡。"
} elseif ($before.Mode -eq 'Correct') {
    Write-Host '上次投递被拒绝（99992351）。请在飞书 API 调试台选中新应用，复制你本人的 Open ID。'
    Write-Host '载入配置后会重新核对空闲状态并重启 3817。无需关闭原窗口，取消可按 Ctrl+C。'
} else { Write-Host "端口 $port 可用。" }
if ($Check) { Write-Host '只读检查完成，未切换服务。'; return }
& $nodePath --check $entry
if ($LASTEXITCODE -ne 0) { throw '服务端构建检查失败，请先重新构建。' }
$launch = [Diagnostics.ProcessStartInfo]::new()
$launch.FileName = $nodePath
$launch.WorkingDirectory = $PSScriptRoot
$launch.Arguments = 'server/dist/index.js'
if ($VideoTrial) { $launch.Arguments += " --feishu-video-trial $VideoTrial" }
if ($BlockDrill) { $launch.Arguments += ' --feishu-block-drill' }
if ($TextDrill) { $launch.Arguments += ' --feishu-text-drill' }
if ($ResumeTestCard) { $launch.Arguments += " --resume-feishu-test $ResumeTestCard" }
if ($TestCard) {
    Write-Host '本次只发一张回调测试卡，不提交生成任务。请确认接收人为你本人。'
    $launch.Arguments += ' --test-feishu-card'
}
$launch.UseShellExecute = $false
$config = Read-StudioFeishuConfig
if ($config.Count) {
    foreach ($key in 'MANJU_FEISHU_APP_ID','MANJU_FEISHU_OPEN_ID','MANJU_FEISHU_TENANT_KEY') {
        $launch.EnvironmentVariables[$key] = $config[$key]
    }
} else {
    $launch.EnvironmentVariables['MANJU_FEISHU_APP_ID'] = (Read-Host 'Feishu App ID (cli_...)').Trim()
    $launch.EnvironmentVariables['MANJU_FEISHU_OPEN_ID'] = (Read-Host 'Your Open ID in this app (ou_...)').Trim()
    $launch.EnvironmentVariables['MANJU_FEISHU_TENANT_KEY'] = (Read-Host 'Tenant key').Trim()
}
if ($launch.EnvironmentVariables['MANJU_FEISHU_APP_ID'] -notmatch '^cli_\w+$' -or
    $launch.EnvironmentVariables['MANJU_FEISHU_OPEN_ID'] -notmatch '^ou_\w+$' -or
    -not $launch.EnvironmentVariables['MANJU_FEISHU_TENANT_KEY']) { throw 'Incomplete Feishu configuration.' }
$secret = if ($config.Count) {
    ConvertTo-SecureString -String $config['MANJU_FEISHU_APP_SECRET'] -AsPlainText -Force
} else { Read-Host 'App Secret (hidden)' -AsSecureString }
$config.Clear()
if (-not $secret.Length) { throw 'Missing App Secret.' }
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    $launch.EnvironmentVariables['MANJU_FEISHU_APP_SECRET'] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if ($ResumeTestCard) { Confirm-StudioTestReceipt $launch.EnvironmentVariables $ResumeTestCard }
    Switch-StudioBackend $before
    $server = [Diagnostics.Process]::Start($launch)
} finally {
    $launch.EnvironmentVariables.Remove('MANJU_FEISHU_APP_SECRET')
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    $secret.Dispose()
}
Write-Host "正在启动漫剧片场 $baseUrl/  |  飞书状态 $baseUrl/api/feishu/status"
for ($n = 0; $n -lt 30 -and -not $server.HasExited; $n++) {
    Start-Sleep -Milliseconds 500
    try { $status = Read-StudioApi 'feishu/status' } catch { continue }
    if ($sendingProbe -and $status.test.state -eq 'failed') { Write-Host "测试投递失败，错误码 $($status.test.errorCode)"; break }
    if ($sendingProbe -and $status.test.state -in 'waiting','received') { Write-Host "测试卡已送达飞书，编号 $($status.test.code)"; break }
    if (-not $sendingProbe -and $status.state -eq 'online') { Write-Host '飞书 online'; break }
    if ($n -eq 29) { Write-Host "飞书状态 $($status.state)，请检查应用配置与网络。" }
}
$server.WaitForExit()
exit $server.ExitCode
