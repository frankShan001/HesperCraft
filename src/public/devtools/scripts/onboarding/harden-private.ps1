param(
  [switch]$Apply,
  [switch]$NoRecurse,
  [string]$Root,
  [string[]]$Paths
)

$ErrorActionPreference = 'Stop'
$PSDefaultParameterValues['*:ErrorAction'] = 'Stop'
$modules = @('courier', 'relay', 'foreman', 'delivery', 'catalog', 'devtools', 'examples')
$excluded = @('node_modules', 'build', 'dist', '.hvigor', '.idea', 'oh_modules', '.venv', '.ohos', 'sdk', 'sdks')
$broadSids = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545')
$requiredSids = @('S-1-5-18', 'S-1-5-32-544')
$readMask = [int64]([System.Security.AccessControl.FileSystemRights]::ReadData -bor
  [System.Security.AccessControl.FileSystemRights]::ListDirectory -bor
  [System.Security.AccessControl.FileSystemRights]::ReadExtendedAttributes -bor
  [System.Security.AccessControl.FileSystemRights]::ExecuteFile -bor
  [System.Security.AccessControl.FileSystemRights]::Traverse -bor
  [System.Security.AccessControl.FileSystemRights]::ReadAttributes -bor
  [System.Security.AccessControl.FileSystemRights]::ReadPermissions) -bor
  [int64]0x80000000 -bor [int64]0x20000000 -bor [int64]0x10000000
$writeMask = [int64]([System.Security.AccessControl.FileSystemRights]::WriteData -bor
  [System.Security.AccessControl.FileSystemRights]::AppendData -bor
  [System.Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor
  [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
  [System.Security.AccessControl.FileSystemRights]::WriteAttributes -bor
  [System.Security.AccessControl.FileSystemRights]::Delete -bor
  [System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor
  [System.Security.AccessControl.FileSystemRights]::TakeOwnership) -bor
  [int64]0x40000000 -bor [int64]0x10000000

function Result([string]$Code, [string]$Mode, [array]$Items, [hashtable]$Counts, [int]$ExitCode = 0) {
  $payload = [ordered]@{ schemaVersion = 1; code = $Code; mode = $Mode; scope = $(if ($NoRecurse) { 'target-only' } else { 'recursive' }); counts = $Counts; items = $Items }
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Depth 5 -Compress))
  $global:LASTEXITCODE = $ExitCode
}

function RelativePath([string]$FullPath) {
  $base = $script:workspaceRoot.TrimEnd('\')
  $value = [IO.Path]::GetFullPath($FullPath)
  if ($value -ieq $base) { return '.' }
  return $value.Substring($base.Length).TrimStart('\').Replace('\', '/')
}

function IsWithin([string]$Parent, [string]$Child) {
  $parentFull = [IO.Path]::GetFullPath($Parent).TrimEnd('\') + '\'
  $childFull = [IO.Path]::GetFullPath($Child)
  return $childFull.StartsWith($parentFull, [StringComparison]::OrdinalIgnoreCase)
}

function IsReparsePoint([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force
  return (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)
}

function HasReparseAncestor([string]$Target) {
  $cursor = [IO.Path]::GetFullPath($Target)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      if (IsReparsePoint $cursor) { return $true }
    }
    $parent = [IO.Directory]::GetParent($cursor)
    if ($null -eq $parent) { break }
    $cursor = $parent.FullName
  }
  return $false
}

function Initialize-LinkCounter {
  if ('HarmonyPrivateLinkCounter' -as [type]) { return }
  $source = @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class HarmonyPrivateLinkCounter {
  [StructLayout(LayoutKind.Sequential)]
  private struct BY_HANDLE_FILE_INFORMATION {
    public uint FileAttributes;
    public uint CreationTimeLow; public uint CreationTimeHigh;
    public uint LastAccessTimeLow; public uint LastAccessTimeHigh;
    public uint LastWriteTimeLow; public uint LastWriteTimeHigh;
    public uint VolumeSerialNumber;
    public uint FileSizeHigh; public uint FileSizeLow;
    public uint NumberOfLinks;
    public uint FileIndexHigh; public uint FileIndexLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern SafeFileHandle CreateFile(string name, uint access, FileShare share, IntPtr security, FileMode creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out BY_HANDLE_FILE_INFORMATION info);
  public static uint Count(string path, bool directory) {
    uint flags = directory ? 0x02000000u : 0u;
    using (var handle = CreateFile(path, 0x80u, FileShare.ReadWrite | FileShare.Delete, IntPtr.Zero, FileMode.Open, flags, IntPtr.Zero)) {
      if (handle.IsInvalid) throw new IOException("metadata_open_failed");
      BY_HANDLE_FILE_INFORMATION info;
      if (!GetFileInformationByHandle(handle, out info)) throw new IOException("metadata_query_failed");
      return info.NumberOfLinks;
    }
  }
}
'@
  Add-Type -TypeDefinition $source -ErrorAction Stop
}

function GetLinkCount([string]$Path, [bool]$Directory) {
  Initialize-LinkCounter
  return [HarmonyPrivateLinkCounter]::Count($Path, $Directory)
}

function IsSensitiveSourcePath([string]$Path) {
  $relative = RelativePath $Path
  if ($relative -notmatch '^src/public/([^/]+)/(.+)$' -or $modules -notcontains $Matches[1]) { return $false }
  $module = $Matches[1]
  $tail = $Matches[2]
  return ($tail -ieq 'build-profile.json5' -or $tail -ieq 'local.properties' -or
    ($module -ieq 'examples' -and $tail -match '^(dice|signing-demo)/build-profile\.json5$') -or
    $tail -match '(^|/)material(/|$)')
}

function AddTree([string]$Start, [System.Collections.Generic.List[object]]$TargetList, [bool]$SourceMode = $false) {
  $stack = [System.Collections.Generic.Stack[string]]::new()
  $stack.Push($Start)
  while ($stack.Count -gt 0) {
    $current = $stack.Pop()
    $relativeCurrent = RelativePath $current
    if (-not $SourceMode -and $relativeCurrent -match '^local/state/security(?:/|$)') { continue }
    $currentItem = Get-Item -LiteralPath $current -Force
    if (($currentItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      $TargetList.Add([pscustomobject]@{ Path = $current; PreCode = 'W_REPARSE_SKIP' })
      continue
    }
    if ((-not $SourceMode) -or (IsSensitiveSourcePath $current)) { $TargetList.Add([pscustomobject]@{ Path = $current; PreCode = $null }) }
    if (-not $currentItem.PSIsContainer) { continue }
    $children = Get-ChildItem -LiteralPath $current -Force
    foreach ($child in $children) {
      if ($SourceMode -and $child.PSIsContainer -and $excluded -contains $child.Name.ToLowerInvariant()) { continue }
      if ($SourceMode) {
        $childFull = [IO.Path]::GetFullPath($child.FullName)
        $relative = RelativePath $childFull
        $isMaterial = $relative -match '(^|/)material$'
        $isProfile = $relative -match '(^|/)build-profile\.json5$'
        $isProperties = $relative -match '(^|/)local\.properties$'
        $inMaterial = $relative -match '(^|/)material/'
        if ($child.PSIsContainer) {
          if ($isMaterial -or $inMaterial -or ($excluded -notcontains $child.Name.ToLowerInvariant())) { $stack.Push($childFull) }
          elseif (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -and ($isMaterial -or $inMaterial)) {
            $TargetList.Add([pscustomobject]@{ Path = $childFull; PreCode = 'W_REPARSE_SKIP' })
          }
          continue
        }
        if (-not ($isProfile -or $isProperties -or $inMaterial)) { continue }
      }
      $stack.Push($child.FullName)
    }
  }
}

function GetTargets([string]$Base, [string[]]$Requested) {
  $list = [System.Collections.Generic.List[object]]::new()
  if ($NoRecurse -and -not $Requested) { throw 'E_HARDEN_SCOPE' }
  if ($Requested -and $Requested.Count -gt 0) {
    foreach ($entry in $Requested) {
      if ([IO.Path]::IsPathRooted($entry) -or $entry -match '(^|[\\/])\.\.?([\\/]|$)' -or $entry.Contains(':')) { throw 'E_HARDEN_SCOPE' }
      $normalized = $entry.Replace('\', '/')
      $target = [IO.Path]::GetFullPath((Join-Path $Base $normalized))
      $localBase = [IO.Path]::GetFullPath((Join-Path $Base 'local')).TrimEnd('\')
      if ($target -ine $localBase -and -not (IsWithin $localBase $target) -and -not (IsSensitiveSourcePath $target)) { throw 'E_HARDEN_SCOPE' }
      if (-not (Test-Path -LiteralPath $target)) { throw 'E_HARDEN_TARGET_MISSING' }
      if (IsReparsePoint $target) { $list.Add([pscustomobject]@{ Path = $target; PreCode = 'W_REPARSE_SKIP' }); continue }
      $item = Get-Item -LiteralPath $target -Force
      if ($item.PSIsContainer -and -not $NoRecurse) { AddTree $target $list ($normalized.StartsWith('src/', [StringComparison]::OrdinalIgnoreCase)) }
      else { $list.Add([pscustomobject]@{ Path = $target; PreCode = $null }) }
    }
  } else {
    $local = Join-Path $Base 'local'
    if (-not (Test-Path -LiteralPath $local)) { throw 'E_HARDEN_LOCAL_MISSING' }
    AddTree $local $list $false
    $source = Join-Path $Base 'src'
    foreach ($module in $modules) {
      $modulePath = Join-Path $source $module
      if (Test-Path -LiteralPath $modulePath) { AddTree $modulePath $list $true }
    }
  }
  $deduped = [System.Collections.Generic.Dictionary[string, object]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($item in $list) { if (-not $deduped.ContainsKey($item.Path)) { $deduped.Add($item.Path, $item) } }
  return @($deduped.Values | Sort-Object { RelativePath $_.Path })
}

function RightsHave([System.Security.AccessControl.FileSystemRights]$Rights, [int64]$Mask) {
  return (([int64]$Rights -band $Mask) -ne 0)
}

function GetDaclText($Acl) {
  return $Acl.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access)
}

function Initialize-DaclWriter {
  if ('HarmonyPrivateDaclWriter' -as [type]) { return }
  $source = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class HarmonyPrivateDaclWriter {
  [DllImport("advapi32.dll", SetLastError=true)]
  private static extern bool GetSecurityDescriptorDacl(IntPtr descriptor, out bool present, out IntPtr dacl, out bool defaulted);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, EntryPoint="SetNamedSecurityInfoW")]
  private static extern uint SetNamedSecurityInfo(string name, uint type, uint information, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
  public static void Write(string path, byte[] descriptor, bool protectedDacl) {
    var pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
    try {
      bool present, defaulted;
      IntPtr dacl;
      if (!GetSecurityDescriptorDacl(pinned.AddrOfPinnedObject(), out present, out dacl, out defaulted) || !present)
        throw new Win32Exception(Marshal.GetLastWin32Error(), "dacl_extract_failed");
      uint flags = 0x00000004u | (protectedDacl ? 0x80000000u : 0x20000000u);
      uint result = SetNamedSecurityInfo(path, 1u, flags, IntPtr.Zero, IntPtr.Zero, dacl, IntPtr.Zero);
      if (result != 0) throw new Win32Exception((int)result, "dacl_write_failed");
    } finally { pinned.Free(); }
  }
}
'@
  Add-Type -TypeDefinition $source -ErrorAction Stop
}

function WriteDacl([string]$Path, $Acl) {
  Initialize-DaclWriter
  [HarmonyPrivateDaclWriter]::Write($Path, $Acl.GetSecurityDescriptorBinaryForm(), $Acl.AreAccessRulesProtected)
}

function GetRuleFlags([bool]$Directory) {
  if ($Directory) { return [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit }
  return [System.Security.AccessControl.InheritanceFlags]::None
}

function AddRequiredRule($Acl, [string]$Sid, [bool]$Directory) {
  $identity = [System.Security.Principal.SecurityIdentifier]::new($Sid)
  $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
    $identity,
    [System.Security.AccessControl.FileSystemRights]::FullControl,
    (GetRuleFlags $Directory),
    [System.Security.AccessControl.PropagationFlags]::None,
    [System.Security.AccessControl.AccessControlType]::Allow)
  $Acl.AddAccessRule($rule)
}

function MakePlan([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force
  $directory = $item.PSIsContainer
  $links = GetLinkCount $Path $directory
  if (-not $directory -and $links -gt 1) {
    return [pscustomobject]@{ Path = $Path; Code = 'W_HARDLINK_SKIP'; Changed = $false; DaclProtectedBefore = $null; WouldProtectDacl = $false; BroadRead = $false; BroadWrite = $false; Links = $links; Acl = $null; OriginalSddl = $null; OriginalProtected = $null }
  }
  if (HasReparseAncestor $Path) {
    return [pscustomobject]@{ Path = $Path; Code = 'W_REPARSE_SKIP'; Changed = $false; DaclProtectedBefore = $null; WouldProtectDacl = $false; BroadRead = $false; BroadWrite = $false; Links = $links; Acl = $null; OriginalSddl = $null; OriginalProtected = $null }
  }
  $acl = Get-Acl -LiteralPath $Path
  $originalSddl = GetDaclText $acl
  $protectedBefore = $acl.AreAccessRulesProtected
  $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
  $broadRead = $false
  $broadWrite = $false
  $inheritedBroad = $false
  foreach ($rule in $rules) {
    if ($broadSids -notcontains $rule.IdentityReference.Value -or $rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
    $hasRead = RightsHave $rule.FileSystemRights $readMask
    $hasWrite = RightsHave $rule.FileSystemRights $writeMask
    if ($hasRead) { $broadRead = $true }
    if ($hasWrite) { $broadWrite = $true }
    if ($rule.IsInherited -and ($hasRead -or $hasWrite)) { $inheritedBroad = $true }
  }
  # Build an access-only descriptor. Reusing Get-Acl's descriptor also carries its
  # audit section, which makes Set-Acl require SeSecurityPrivilege on some hosts.
  $raw = [System.Security.AccessControl.RawSecurityDescriptor]::new($originalSddl)
  $raw.SetFlags($raw.ControlFlags -bor [System.Security.AccessControl.ControlFlags]::DiscretionaryAclProtected)
  for ($i = $raw.DiscretionaryAcl.Count - 1; $i -ge 0; $i--) {
    $ace = $raw.DiscretionaryAcl[$i]
    if ($ace -is [System.Security.AccessControl.QualifiedAce] -and
        $broadSids -contains $ace.SecurityIdentifier.Value -and
        $ace.AceQualifier -eq [System.Security.AccessControl.AceQualifier]::AccessAllowed -and
        (([int64]$ace.AccessMask -band ($readMask -bor $writeMask)) -ne 0)) {
      $raw.DiscretionaryAcl.RemoveAce($i)
      continue
    }
    $ace.AceFlags = $ace.AceFlags -band (-bnot [System.Security.AccessControl.AceFlags]::Inherited)
  }
  $plan = if ($directory) { [System.Security.AccessControl.DirectorySecurity]::new() }
          else { [System.Security.AccessControl.FileSecurity]::new() }
  $plan.SetSecurityDescriptorSddlForm($raw.GetSddlForm([System.Security.AccessControl.AccessControlSections]::Access),
    [System.Security.AccessControl.AccessControlSections]::Access)
  $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  foreach ($sid in @($currentSid) + $requiredSids) { AddRequiredRule $plan $sid $directory }
  $changed = (GetDaclText $plan) -cne $originalSddl
  $code = if ($changed) { 'W_ACL_CHANGE' } else { 'I_ACL_PRIVATE' }
  return [pscustomobject]@{ Path = $Path; Code = $code; Changed = $changed; DaclProtectedBefore = $protectedBefore; WouldProtectDacl = (-not $protectedBefore); BroadRead = $broadRead; BroadWrite = $broadWrite; Links = $links; Acl = $plan; OriginalSddl = $originalSddl; OriginalProtected = $protectedBefore }
}

function NewRestrictedAcl($Acl, [bool]$Directory) {
  $Acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($Acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) { $null = $Acl.RemoveAccessRuleSpecific($rule) }
  $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  foreach ($sid in @($currentSid) + $requiredSids) { AddRequiredRule $Acl $sid $Directory }
  return $Acl
}

function EnsureBackupDirectory([string]$Path) {
  $securityRoot = Join-Path $script:workspaceRoot 'local'
  $cursor = $securityRoot
  $createdSecurity = $false
  foreach ($part in @('state', 'security')) {
    $cursor = Join-Path $cursor $part
    if (Test-Path -LiteralPath $cursor) {
      if (HasReparseAncestor $cursor) { throw 'E_HARDEN_BACKUP_REPARSE' }
      if (-not (Get-Item -LiteralPath $cursor -Force).PSIsContainer) { throw 'E_HARDEN_BACKUP_STORE' }
    } else {
      $null = [IO.Directory]::CreateDirectory($cursor)
      if ($part -eq 'security') { $createdSecurity = $true }
    }
  }
  $acl = Get-Acl -LiteralPath $Path
  $sddl = GetDaclText $acl
  $protected = $acl.AreAccessRulesProtected
  $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
  $allowed = @([System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value) + $requiredSids
  $safe = $protected
  foreach ($rule in $rules) {
    if ($broadSids -contains $rule.IdentityReference.Value -and $rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
        ((RightsHave $rule.FileSystemRights $readMask) -or (RightsHave $rule.FileSystemRights $writeMask))) { $safe = $false }
    if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and $allowed -notcontains $rule.IdentityReference.Value -and
        ((RightsHave $rule.FileSystemRights $readMask) -or (RightsHave $rule.FileSystemRights $writeMask))) { $safe = $false }
  }
  if ($createdSecurity) {
    $secure = NewRestrictedAcl $acl $true
    Set-Acl -LiteralPath $Path -AclObject $secure
  } elseif (-not $safe) { throw 'E_HARDEN_BACKUP_STORE' }
}

function WritePrivateBackup([array]$Plans) {
  $directory = Join-Path $script:workspaceRoot 'local/state/security'
  EnsureBackupDirectory $directory
  $timestamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
  $backup = Join-Path $directory ("acl-$timestamp.json")
  $records = @($Plans | Where-Object Changed | ForEach-Object {
    [ordered]@{ path = RelativePath $_.Path; daclSddl = $_.OriginalSddl; daclProtected = [bool]$_.OriginalProtected }
  })
  $json = $records | ConvertTo-Json -Depth 4
  $stream = $null
  try {
    $stream = [IO.File]::Open($backup, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush($true)
    $stream.Dispose(); $stream = $null
    $fileAcl = NewRestrictedAcl (Get-Acl -LiteralPath $backup) $false
    Set-Acl -LiteralPath $backup -AclObject $fileAcl
    return $backup
  } catch {
    if ($null -ne $stream) { $stream.Dispose() }
    if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
    throw 'E_HARDEN_BACKUP_WRITE'
  }
}

function RestoreOriginalDacl($Plan) {
  $directory = (Get-Item -LiteralPath $Plan.Path -Force).PSIsContainer
  $acl = if ($directory) { [System.Security.AccessControl.DirectorySecurity]::new() }
         else { [System.Security.AccessControl.FileSecurity]::new() }
  $acl.SetSecurityDescriptorSddlForm($Plan.OriginalSddl, [System.Security.AccessControl.AccessControlSections]::Access)
  WriteDacl $Plan.Path $acl
}

function VerifyHardened($Plan) {
  $acl = Get-Acl -LiteralPath $Plan.Path
  if (-not $acl.AreAccessRulesProtected) { return $false }
  $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
  foreach ($rule in $rules) {
    if ($broadSids -contains $rule.IdentityReference.Value -and $rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
        ((RightsHave $rule.FileSystemRights $readMask) -or (RightsHave $rule.FileSystemRights $writeMask))) { return $false }
  }
  return $true
}

try {
  $stage = 'root'
  if (-not $Root) { $Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../../..')) }
  $script:workspaceRoot = [IO.Path]::GetFullPath($Root)
  if ((-not (Test-Path -LiteralPath $script:workspaceRoot -PathType Container)) -or
      ([IO.Path]::GetPathRoot($script:workspaceRoot).TrimEnd('\') -eq $script:workspaceRoot.TrimEnd('\')) -or
      (HasReparseAncestor $script:workspaceRoot)) { throw 'E_HARDEN_ROOT' }
  $localRoot = Join-Path $script:workspaceRoot 'local'
  $sourceRoot = Join-Path $script:workspaceRoot 'src'
  if (-not (Test-Path -LiteralPath $localRoot -PathType Container) -or -not (Test-Path -LiteralPath $sourceRoot -PathType Container)) { throw 'E_HARDEN_WORKSPACE' }
  $stage = 'targets'
  $targets = GetTargets $script:workspaceRoot $Paths
  $plans = [System.Collections.Generic.List[object]]::new()
  $failed = $false
  $stage = 'inspect'
  foreach ($target in $targets) {
    if ($target.PreCode) {
      $plans.Add([pscustomobject]@{ Path = $target.Path; Code = $target.PreCode; Changed = $false; DaclProtectedBefore = $null; WouldProtectDacl = $false; BroadRead = $false; BroadWrite = $false; Links = $null; Acl = $null; OriginalSddl = $null; OriginalProtected = $null })
      continue
    }
    try { $plans.Add((MakePlan $target.Path)) }
    catch {
      $failed = $true
      $plans.Add([pscustomobject]@{ Path = $target.Path; Code = 'E_HARDEN_INSPECT'; Changed = $false; DaclProtectedBefore = $null; WouldProtectDacl = $false; BroadRead = $false; BroadWrite = $false; Links = $null; Acl = $null; OriginalSddl = $null; OriginalProtected = $null })
    }
  }
  $changePlans = @($plans | Where-Object Changed)
  if (-not $Apply) {
    $items = @($plans | ForEach-Object {
      [ordered]@{ code = $_.Code; path = RelativePath $_.Path; broadRead = [bool]$_.BroadRead; broadWrite = [bool]$_.BroadWrite; daclProtectedBefore = $_.DaclProtectedBefore; wouldProtectDacl = [bool]$_.WouldProtectDacl; hardlinkCount = $_.Links }
    })
    $counts = @{ targets = $plans.Count; wouldChange = $changePlans.Count; hardlinkSkipped = @($plans | Where-Object Code -eq 'W_HARDLINK_SKIP').Count; reparseSkipped = @($plans | Where-Object Code -eq 'W_REPARSE_SKIP').Count; inspectFailed = @($plans | Where-Object Code -eq 'E_HARDEN_INSPECT').Count }
    Result $(if ($failed) { 'E_HARDEN_INSPECT' } elseif ($changePlans.Count) { 'I_HARDEN_PREVIEW' } else { 'I_HARDEN_ALREADY_PRIVATE' }) 'preview' $items $counts $(if ($failed) { 1 } else { 0 })
    return
  }
  if ($failed) { throw 'E_HARDEN_INSPECT' }
  if ($changePlans.Count -eq 0) {
    $items = @($plans | ForEach-Object { [ordered]@{ code = $_.Code; path = RelativePath $_.Path } })
    Result 'I_HARDEN_ALREADY_PRIVATE' 'apply' $items @{ targets = $plans.Count; changed = 0; backupCreated = $false; rolledBack = $false } 0
    return
  }
  $stage = 'backup'
  $backup = WritePrivateBackup $changePlans
  $changed = [System.Collections.Generic.List[object]]::new()
  try {
    $stage = 'apply'
    foreach ($plan in $changePlans) {
      $currentAction = 'precheck'
      if (HasReparseAncestor $plan.Path) { throw 'E_HARDEN_REPARSE_RACE' }
      $links = GetLinkCount $plan.Path ((Get-Item -LiteralPath $plan.Path -Force).PSIsContainer)
      if (-not (Get-Item -LiteralPath $plan.Path -Force).PSIsContainer -and $links -gt 1) { throw 'E_HARDEN_HARDLINK_RACE' }
      $currentAction = 'write'
      WriteDacl $plan.Path $plan.Acl
      $changed.Add($plan)
      $currentAction = 'verify'
      if (-not (VerifyHardened $plan)) { throw 'E_HARDEN_VERIFY' }
    }
  } catch {
    $failureAction = $currentAction
    $failureType = $_.Exception.GetType().Name
    $failedPlanProtected = if ($null -ne $plan) { $plan.Acl.AreAccessRulesProtected } else { $null }
    $failedPlanBroadRules = if ($null -ne $plan) { @($plan.Acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | Where-Object {
      $broadSids -contains $_.IdentityReference.Value -and $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
      ((RightsHave $_.FileSystemRights $readMask) -or (RightsHave $_.FileSystemRights $writeMask))
    }).Count } else { $null }
    $failedActualProtected = $null
    $failedActualBroadRules = $null
    if ($currentAction -eq 'verify') {
      $actual = Get-Acl -LiteralPath $plan.Path
      $failedActualProtected = $actual.AreAccessRulesProtected
      $failedActualBroadRules = @($actual.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | Where-Object {
        $broadSids -contains $_.IdentityReference.Value -and $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
        ((RightsHave $_.FileSystemRights $readMask) -or (RightsHave $_.FileSystemRights $writeMask))
      }).Count
    }
    $stage = 'rollback'
    $rollbackFailed = $false
    $rollbackFailureType = $null
    $rollbackPlans = $changed.ToArray()
    [array]::Reverse($rollbackPlans)
    foreach ($plan in $rollbackPlans) {
      try { RestoreOriginalDacl $plan } catch { $rollbackFailed = $true; $rollbackFailureType = $_.Exception.GetType().Name }
    }
    $items = @($changePlans | ForEach-Object { [ordered]@{ code = if ($rollbackFailed) { 'E_HARDEN_ROLLBACK' } else { 'E_HARDEN_ROLLED_BACK' }; path = RelativePath $_.Path } })
    Result $(if ($rollbackFailed) { 'E_HARDEN_ROLLBACK' } else { 'E_HARDEN_APPLY_ROLLED_BACK' }) 'apply' $items @{ targets = $plans.Count; changed = $changed.Count; backupCreated = $true; rolledBack = (-not $rollbackFailed); failureAction = $failureAction; failureType = $failureType; rollbackFailureType = $rollbackFailureType; plannedProtected = $failedPlanProtected; plannedBroadRules = $failedPlanBroadRules; actualProtected = $failedActualProtected; actualBroadRules = $failedActualBroadRules } 1
    return
  }
  $items = @($plans | ForEach-Object {
    $code = if ($_.Changed) { 'I_HARDENED' } else { $_.Code }
    [ordered]@{ code = $code; path = RelativePath $_.Path }
  })
  Result 'I_HARDEN_APPLIED' 'apply' $items @{ targets = $plans.Count; changed = $changed.Count; backupCreated = $true; rolledBack = $false } 0
} catch {
  $code = $_.Exception.Message
  if ($code -notmatch '^E_HARDEN_[A-Z0-9_]+$') {
    if ($stage -in @('root', 'targets', 'inspect', 'backup', 'apply', 'rollback')) { $code = "E_HARDEN_$($stage.ToUpperInvariant())" }
    else { $code = 'E_HARDEN_FAILED' }
  }
  Result $code $(if ($Apply) { 'apply' } else { 'preview' }) @() @{ targets = 0; wouldChange = 0; changed = 0; backupCreated = $false; rolledBack = $false } 1
}
