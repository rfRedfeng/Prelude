# Windows 4.1.128, Chinese UI. Foreground console only. Never send keystrokes,
# synthesize coordinates, modify the project or switch the active window.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [string]$Session,
    [switch]$List
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\prelude-session.ps1"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$client = [guid]::NewGuid().ToString('N')
$extension = '2e5226685b954c85b44a0765bcf6c44b'
$code = @'
const q=__CLI__.args;
const here=async()=>({
 project:(await eda.dmt_Project.getCurrentProjectInfo())?.uuid,
 frames:await eda.sch_PrimitiveComponent.getAllPrimitiveId('sheet',false)
});
const page=await here();
if(!page.project || page.frames?.length!==1) throw Error('Open a single simulation page');
if(q.method==='identity') return {project:page.project,frame:page.frames[0]};
if(page.project!==q.params.project || page.frames[0]!==q.params.frame) throw Error('Page changed');
const bus=eda.sys_MessageBus;
return await new Promise((resolve,reject)=>{
 const finish=(err,value)=>{ clearTimeout(timer); task.cancel(); if(err) reject(err); else resolve(value); };
 const task=bus.subscribe('prelude-reply-v1',r=>{
   if(r?.id===q.id) finish(r.ok?null:Error(r.error || 'Request failed'),r.data);
 });
 const timer=setTimeout(()=>finish(Error('Playback link timeout')),3000);
 try{ Promise.resolve(bus.publish('prelude-request-v1',q)).catch(e=>finish(e)); }
 catch(e){finish(e);}
});
'@

function Read-Playback([string]$Operation, [int]$Sequence = 0) {
    $argsForLink = @{client=$client;link=$Operation;id=$Sequence;project=$page.project;frame=$page.frame}
    $request = @{id=[guid]::NewGuid().ToString('N');method='playback';params=$argsForLink}
    if ($Operation -eq 'identity') { $request.method='identity' }
    Invoke-PreludeClient 'invoke' @{session=$Session;extUuid=$extension;code=$code;args=$request;timeout=4000}
}

function Find-PlaybackWindow {
    $filter = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $target.title)
    $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children, $filter)
    if ($windows.Count -ne 1 -or $windows[0].Current.IsOffscreen -or
        (Get-Process -Id $windows[0].Current.ProcessId).Path -ne $Exe) {
        throw 'Expected one visible EDA window with the exact session title.'
    }
    return $windows[0]
}

function Get-PlaybackToolbar {
    $currentWindow = Find-PlaybackWindow
    if ($currentWindow.Current.NativeWindowHandle -ne $windowHandle) { throw 'Window changed.' }
    $bars = $currentWindow.FindAll([System.Windows.Automation.TreeScope]::Descendants,
        [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::AutomationIdProperty,'toolbar-bottom'))
    if ($bars.Count -ne 1) { throw 'Cannot identify the simulator toolbar.' }
    $children = $bars[0].FindAll([System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition)
    $items = @()
    foreach ($label in @('开始/暂停','停止仿真','仿真时间')) {
        $match = @($children | Where-Object { $_.Current.HelpText -ceq $label -and !$_.Current.IsOffscreen })
        if ($match.Count -ne 1) { throw "Missing or ambiguous toolbar item $label" }
        $items += $match[0]
    }
    if ($items[0].Current.ClassName -notmatch 'toolbar-bottom-item_' -or
        $items[1].Current.ClassName -notmatch 'toolbar-bottom-item_' -or
        $items[2].Current.ClassName -notmatch 'simulation-cirtime_') { throw 'Unknown toolbar layout.' }
    return @{Buttons=$items;Idle=$items[1].Current.ClassName.Contains('toolbar-button-disable')}
}

function Send-Playback($State) {
    $required = @{SESSION_START='stopped';SESSION_PAUSE='running';SESSION_RESUME='paused'}
    $kind = $State.action
    if ($kind -eq 'SESSION_STOP') {
        if ($State.phase -notin @('running','paused')) { throw 'No native run to stop.' }
        $index = 1
    } else {
        if (!$required.ContainsKey($kind) -or $required[$kind] -cne $State.phase) { throw 'Unexpected native state.' }
        $index = 0
    }
    $bar = Get-PlaybackToolbar
    if ($bar.Idle -ne ($State.phase -eq 'stopped')) { throw 'Native state changed.' }
    $button = $bar.Buttons[$index]
    $action = $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    # Recheck the drawing AND reserve this exact numbered command. A lost reply
    # cannot cause another toggle. Completion is a real SESSION_* pull event.
    $approved = Read-Playback 'claim' $State.seq
    if ($approved.stale) { return }
    if ($approved.action -cne $kind -or $approved.seq -ne $State.seq -or $approved.phase -ne $State.phase -or
        $window.Current.Name -cne $target.title -or $window.Current.IsOffscreen -or
        !$button.Current.IsEnabled -or $button.Current.IsOffscreen -or
        $button.Current.ClassName.Contains('toolbar-button-disable') -or
        $bar.Buttons[1].Current.ClassName.Contains('toolbar-button-disable') -ne $bar.Idle) {
        throw 'Command changed before confirmation.'
    }
    $action.Invoke()
    Write-Host "请求 #$($State.seq) $kind"
}

$attached = $false
try {
    $Exe = (Get-Item -LiteralPath $Exe).FullName
    if ([IO.Path]::GetFileName($Exe) -ne 'lceda-pro.exe') { throw 'Select lceda-pro.exe.' }
    Start-PreludeClient -Exe $Exe
    $live = @( (Invoke-PreludeClient 'session.list' @{}) | Where-Object { $_.status -eq 'alive' -and !$_.headless })
    if ($List) { $live | Select-Object sessionId,title | Format-List; return }
    if ($Session) { $live = @($live | Where-Object { $_.sessionId -ceq $Session }) }
    if ($live.Count -ne 1) { throw '请用 -List 列出窗口，使用 -Session 指定唯一的仿真窗口。' }
    $target = $live[0]
    $Session = $target.sessionId
    if ($target.title -notmatch 'V4\.1\.128$') { throw '仅支持中文专业版 4.1.128。' }
    $extensions = Invoke-PreludeClient 'functions' @{session=$Session}
    foreach ($name in @('maplen-prelude','simulation-with-simulide')) {
        $ext = @($extensions | Where-Object { $_.config.name -eq $name -and $_.isEnable })
        if ($ext.Count -ne 1 -or ($name -eq 'maplen-prelude' -and $ext[0].uuid -ne $extension) -or
            ($name -eq 'simulation-with-simulide' -and $ext[0].config.version -ne '1.10.1')) {
            throw "双向联动需要已启用的 $name，请检查扩展管理器。"
        }
    }
    $window = Find-PlaybackWindow
    $windowHandle = $window.Current.NativeWindowHandle
    if (!(Get-PlaybackToolbar).Idle) { throw '请先停止 EDA 原生仿真。' }
    $page = Read-Playback 'identity'
    if (!$page.project -or !$page.frame) { throw '未找到当前图页。' }
    $state = Read-Playback 'attach'
    if ($state.phase -ne 'stopped') { throw '请安装同一批次 Prelude，双击主控绑定固件并停机。' }
    $attached = $true
    Write-Host '已连接当前图页。可从原生播放栏、主控或 Prelude 菜单操作。停机后按 Ctrl+C 解除。'
    $phase = 'stopped'
    while ($true) {
        Start-Sleep -Milliseconds 160
        $state = Read-Playback 'poll'
        if ($state.phase -notin @('running','paused','stopped')) { throw '联动已失效。' }
        if ($phase -ne $state.phase) {
            $phase = $state.phase
            Write-Host "原生回执 $phase"
        }
        if ($state.action) { Send-Playback $state }
    }
} catch {
    Write-Warning '联动未建立或已中断。请检查图页及两端的停止状态。不会重试按钮。'
    throw
} finally {
    try { if ($attached) { $null = Read-Playback 'detach' } }
    finally { Stop-PreludeClient }
}
