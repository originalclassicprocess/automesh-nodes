import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
test('Windows setup stays navigable during background checks and commits into fresh configuration',{skip:process.platform!=='win32',timeout:30000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'automesh-setup-ui-')),quote=s=>"'"+s.replaceAll("'","''")+"'";
 const script=`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
function Assert($Value,[string]$Message) { if (!$Value) { throw $Message } }
$taskUi=${quote(resolve('adapters/windows/node-ui.ps1'))}
$taskTokens=$null; $taskParseErrors=$null
$taskAst=[Management.Automation.Language.Parser]::ParseInput([IO.File]::ReadAllText($taskUi,[Text.Encoding]::UTF8),[ref]$taskTokens,[ref]$taskParseErrors)
Assert ($taskParseErrors.Count -eq 0) 'UI parse failed'
foreach ($taskFunction in $taskAst.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)) { . ([scriptblock]::Create($taskFunction.Extent.Text)) }
. ([scriptblock]::Create([IO.File]::ReadAllText(${quote(resolve('adapters/windows/setup.ps1'))},[Text.Encoding]::UTF8)))
$taskDeployment=@{appOrigin='https://automesh.online'}
$script:taskBrandIcon=New-Object Drawing.Icon(${quote(resolve('assets/brand/automesh-node.ico'))},48,48)
Add-Type -TypeDefinition 'public class QuietNodeForm : System.Windows.Forms.Form { protected override bool ShowWithoutActivation { get { return true; } } }' -ReferencedAssemblies System.Windows.Forms
$taskForm=New-Object QuietNodeForm; $taskForm.ClientSize=New-Object Drawing.Size(780,740)
$taskTabs=New-Object Windows.Forms.TabControl; $taskFooter=New-Object Windows.Forms.FlowLayoutPanel
$taskDashboard=New-Object Windows.Forms.FlowLayoutPanel
$taskForm.Font=New-Object Drawing.Font('Segoe UI',10); $taskForm.BackColor=[Drawing.Color]::FromArgb(244,243,239); $taskForm.ForeColor=[Drawing.Color]::FromArgb(25,62,59)
$taskPage=New-Object Windows.Forms.TabPage; $taskPage.Controls.Add($taskDashboard); $taskTabs.TabPages.Add($taskPage)
$taskTabs.Dock='Fill'; $taskFooter.Dock='Bottom'; $taskFooter.Height=62
$taskForm.Controls.Add($taskTabs); $taskForm.Controls.Add($taskFooter)
try {
 Task-BuildSetup
 $script:taskConfig=@{allowedOrigins=@('https://automesh.online');lanAddress='192.168.1.5';port=3003;controlPort=3004}
 $script:taskSetupPhase='steps'; $script:taskSetupMode='pc'; $script:taskSetupMemberCount=1
 $script:taskSetupLastRuntime=Get-Date; $script:taskDesiredRunning=$true
 $script:taskSetupFacts=@{certificate=$true;localHttps=$true;trusted=$true}
 $script:taskSetupProcess=@{checking=$true}; $script:taskNetworkProcess=@{checking=$true}
 Task-RenderSetup
 Assert ($script:taskSetupAction.Text -eq 'Открыть ноду') 'completed setup action missing'
 Assert $script:taskSetupAction.Enabled 'background checks disabled Open node'
 foreach ($taskPhase in @('steps','welcome','phone-choice')) {
  $script:taskSetupPhase=$taskPhase
  foreach ($taskSize in @((New-Object Drawing.Size(780,740)),(New-Object Drawing.Size(704,581)))) {
   $taskForm.ClientSize=$taskSize; Task-RenderSetup; $taskForm.PerformLayout(); $script:taskSetupContent.PerformLayout()
   Assert (!$script:taskSetupContent.HorizontalScroll.Visible) ('horizontal overflow: '+$taskPhase)
  }
 }
 $script:taskSetupPhase='steps'; $taskForm.ClientSize=New-Object Drawing.Size(780,740); Task-RenderSetup

 if ($env:AUTOMESH_UI_QA_DIR) {
  $taskForm.Opacity=0; $taskForm.ShowInTaskbar=$false; $taskForm.Icon=$script:taskBrandIcon; $taskForm.Show(); [Windows.Forms.Application]::DoEvents(); $taskForm.PerformLayout(); $script:taskSetupContent.PerformLayout()
  $taskBitmap=New-Object Drawing.Bitmap(780,740)
  try { $taskForm.DrawToBitmap($taskBitmap,(New-Object Drawing.Rectangle(0,0,780,740))); $taskBitmap.Save((Join-Path $env:AUTOMESH_UI_QA_DIR 'ready.png'),[Drawing.Imaging.ImageFormat]::Png) } finally { $taskBitmap.Dispose() }
  $script:taskSetupLastRuntime=$null; $script:taskBackendStartedAt=(Get-Date).AddSeconds(-12); $script:taskSetupFacts.localHttps=$false
  Task-RenderSetup; $script:taskSetupContent.PerformLayout()
  $taskBitmap=New-Object Drawing.Bitmap(780,740)
  try { $taskForm.DrawToBitmap($taskBitmap,(New-Object Drawing.Rectangle(0,0,780,740))); $taskBitmap.Save((Join-Path $env:AUTOMESH_UI_QA_DIR 'starting.png'),[Drawing.Imaging.ImageFormat]::Png) } finally { $taskBitmap.Dispose() }
  $script:taskSetupLastRuntime=Get-Date; $script:taskSetupFacts.localHttps=$true; Task-RenderSetup
 }

 for ($taskCycle=0;$taskCycle -lt 3;$taskCycle++) {
  $script:taskSetupProcess=$null; Task-RenderSetup; Assert $script:taskSetupAction.Enabled 'idle probe disabled Open node'
  $script:taskSetupProcess=@{checking=$true}; Task-RenderSetup; Assert $script:taskSetupAction.Enabled 'active probe disabled Open node'
 }
 $script:taskWrites=0
 function Task-ReadConfig { return @{allowedOrigins=@('https://automesh.online');lanAddress='192.168.1.99';port=3003;controlPort=3004;retained='newest'} }
 function Task-WriteConfig($Value) { $script:taskWrites++; $script:taskWritten=$Value; $script:taskConfig=$Value }
 Task-FinishSetup
 Assert ($script:taskSetupPhase -eq 'overview') 'ready dashboard blocked by network worker'
 Assert ($script:taskWrites -eq 0) 'configuration raced active preparation'
 Assert $script:taskSetupCompletionPending 'completion was not queued'
 $script:taskNetworkProcess=$null; Task-PersistSetupCompletion
 Assert ($script:taskWrites -eq 1) 'completion not persisted after preparation'
 Assert ($script:taskWritten.lanAddress -eq '192.168.1.99' -and $script:taskWritten.retained -eq 'newest') 'stale UI overwrote renewed configuration'
 Assert ($script:taskWritten.setupCompleted -eq 1) 'completion flag missing'
 $script:taskSetupFacts.trusted=$false; Assert (!(Task-CanOpenNode)) 'untrusted node reported ready'
 $script:taskSetupFacts.trusted=$true; $script:taskStopping=$true; Assert (!(Task-CanOpenNode)) 'stopping node reported ready'
 $script:taskStopping=$false; $script:taskPendingConfig=@{changing=$true}; Assert (!(Task-CanOpenNode)) 'pending config reported ready'
 $script:taskPendingConfig=$null; $script:taskRestartPending=$true; Assert (!(Task-CanOpenNode)) 'restarting node reported ready'
 $script:taskRestartPending=$false; $script:taskProcess=@{alive=$true}; $script:taskDesiredRunning=$false
 $script:taskSetupError='startup_timeout'; $script:taskNetworkWarning='late'
 Task-RecordRuntime @{members=@()}
 Assert ($script:taskDesiredRunning -and !$script:taskSetupError -and !$script:taskNetworkWarning) 'late authenticated readiness did not recover startup'
 $script:taskStopping=$true; $script:taskDesiredRunning=$false; $script:taskSetupError='startup_timeout'
 Task-RecordRuntime @{members=@()}
 Assert (!$script:taskDesiredRunning) 'status canceled explicit stop'
 Write-Output 'PASS: actual WinForms Open node, repeat probes, deferred fresh-config commit, readiness gates and late-start recovery'
} finally { $taskForm.Dispose(); $script:taskBrandIcon.Dispose() }
`;
 try{const file=join(dir,'setup-check.ps1');await writeFile(file,'\ufeff'+script,'utf8');const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass','-File',file],{encoding:'utf8',windowsHide:true,timeout:25000});assert.equal(r.status,0,r.stdout+r.stderr);assert.match(r.stdout,/PASS:/);}finally{await rm(dir,{recursive:true,force:true});}
});
