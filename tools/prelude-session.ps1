# Dot-source this file. Use one sequential client per script and stop it in finally.
# Protocol and envelope match src/tools/eda-cosim-mcp/server.py.
if (-not (Get-Variable -Name PreludeMcpSession -Scope Script -ErrorAction SilentlyContinue)) {
    $script:PreludeMcpSession = $null
}

function Stop-PreludeClient {
    $session = $script:PreludeMcpSession
    $script:PreludeMcpSession = $null
    if ($null -eq $session) { return }
    $process = $session.Process
    try {
        try { $process.StandardInput.BaseStream.Close() } catch {}
        if (-not $process.WaitForExit(2000)) {
            # Only the child started here. Never close an editor by name.
            if (-not $process.HasExited) { $process.Kill() }
            if (-not $process.WaitForExit(2000)) {
                throw 'The Prelude stdio bridge did not exit.'
            }
        }
    }
    finally { $process.Dispose() }
}

function Wait-PreludeRpcTask {
    param([System.Threading.Tasks.Task]$Task, [System.Diagnostics.Stopwatch]$Clock)
    $remaining = 130000 - $Clock.ElapsedMilliseconds
    if ($remaining -le 0 -or -not $Task.Wait([int]$remaining)) {
        throw 'MCP timed out. No retry was made. Check the client state before resubmitting.'
    }
}

function Send-PreludeSessionRpc {
    param([string]$Method, [hashtable]$Parameters, [switch]$Notify)
    $session = $script:PreludeMcpSession
    if ($null -eq $session) { throw 'Start-PreludeClient must run first.' }
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    $session.Sequence++
    $request = @{ jsonrpc = '2.0'; method = $Method; params = $Parameters }
    if (-not $Notify) { $request['id'] = $session.Sequence }

    # PS 5.1 lacks ProcessStartInfo.StandardInputEncoding. Send bytes directly.
    $json = ConvertTo-Json -InputObject $request -Depth 100 -Compress -ErrorAction Stop
    $bytes = $session.Utf8.GetBytes($json + "`n")
    $pipe = $session.Process.StandardInput.BaseStream
    Wait-PreludeRpcTask ($pipe.WriteAsync($bytes, 0, $bytes.Length)) $clock
    Wait-PreludeRpcTask ($pipe.FlushAsync()) $clock
    if ($Notify) { return }

    # Client logs and unrelated notifications must not reset the deadline.
    while ($true) {
        $read = $session.Process.StandardOutput.ReadLineAsync()
        Wait-PreludeRpcTask $read $clock
        $line = $read.GetAwaiter().GetResult()
        if ($null -eq $line) { throw "MCP closed the connection during $Method." }
        if ($line.Length -gt 16MB) { throw 'MCP response line exceeds the size limit.' }
        if (-not $line.TrimStart().StartsWith('{')) { continue }
        try { $message = ConvertFrom-Json -InputObject $line -ErrorAction Stop }
        catch { continue }
        if ($null -eq $message -or -not $message.PSObject.Properties['id'] -or
            $message.id -is [string] -or $message.id -ne $session.Sequence) { continue }
        if ($message.PSObject.Properties['error'] -or -not $message.PSObject.Properties['result']) {
            throw "MCP request failed during $Method."
        }
        return ,$message.result
    }
}

function Start-PreludeClient {
    param([Parameter(Mandatory = $true)][string]$Exe)
    if ($null -ne $script:PreludeMcpSession) { throw 'A Prelude stdio bridge is already open.' }
    $file = Get-Item -LiteralPath $Exe -ErrorAction Stop
    if ($file -isnot [System.IO.FileInfo]) { throw 'Expected an executable file.' }
    $utf8 = [System.Text.UTF8Encoding]::new($false, $true)
    $info = [System.Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $file.FullName
    $info.Arguments = '--mcp stdio'
    $info.WorkingDirectory = $file.DirectoryName
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $utf8
    $process = [System.Diagnostics.Process]::Start($info)
    if ($null -eq $process) { throw 'Could not start the Prelude stdio bridge.' }
    $script:PreludeMcpSession = @{ Process = $process; Sequence = 0; Utf8 = $utf8 }
    try {
        # Drain stderr without retaining logs or blocking the stdout reader.
        $script:PreludeMcpSession.Drain = $process.StandardError.BaseStream.CopyToAsync([System.IO.Stream]::Null)
        $init = @{
            protocolVersion = '2025-06-18'
            capabilities = @{}
            clientInfo = @{ name = 'eda-cosim'; version = '1.0.0' }
        }
        $null = Send-PreludeSessionRpc 'initialize' $init
        Send-PreludeSessionRpc 'notifications/initialized' @{} -Notify
    }
    catch {
        Stop-PreludeClient
        throw
    }
}

function Invoke-PreludeClient {
    param([Parameter(Mandatory = $true)][string]$Path, [hashtable]$Payload = @{})
    try {
        $result = Send-PreludeSessionRpc 'tools/call' @{
            name = 'lceda-pro.call'
            arguments = @{ path = $Path; input = $Payload }
        }
        if ($null -eq $result -or ($result.PSObject.Properties['isError'] -and $result.isError)) {
            throw "MCP tool failed for $Path."
        }
        $reply = $null
        if ($result.PSObject.Properties['structuredContent']) { $reply = $result.structuredContent }
        if ($null -eq $reply -or -not $reply.PSObject.Properties['ok']) {
            $reply = ConvertFrom-Json -InputObject $result.content[0].text -ErrorAction Stop
        }
        if ($null -eq $reply -or -not $reply.PSObject.Properties['ok'] -or
            $reply.ok -isnot [bool] -or -not $reply.ok -or
            ($reply.PSObject.Properties['path'] -and $reply.path -cne $Path) -or
            -not $reply.PSObject.Properties['data']) {
            throw "Invalid or unsuccessful MCP reply for $Path."
        }
        return ,$reply.data
    }
    catch {
        Stop-PreludeClient
        throw
    }
}
