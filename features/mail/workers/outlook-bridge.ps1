# Outlook bridge: one PowerShell with a COM connection to the classic Outlook on this PC. The plugin's
# server keeps it running; a script can start it for one command.
#
# Protocol: one JSON object per line on stdin, { "id": n, "op": "...", "args": { ... } }, and one
# JSON object per line on stdout, { "id": n, "result": ... } or { "id": n, "error": "..." }.
#
# Keep this file ASCII-only: Windows PowerShell 5.1 reads a script without a BOM in the ANSI code
# page, and Korean text in it would break parsing. Korean comes from Outlook at run time, which is
# fine, since stdout is written as UTF-8.
#
# Everything goes through Outlook's own object model, so Outlook decides what may be read: rights
# protected mail is readable here exactly when it is readable in Outlook for this user. Every question
# to it crosses into another process, so ask few.

$ErrorActionPreference = 'Stop'

$TAG = 'http://schemas.microsoft.com/mapi/proptag/'
$PR_HASATTACH = $TAG + '0x0E1B000B'
$PR_ATTACH_CONTENT_ID = $TAG + '0x3712001F'
$PR_ATTACHMENT_HIDDEN = $TAG + '0x7FFE000B'
$PR_PREVIEW = $TAG + '0x3FD9001F'
$PR_SMTP = $TAG + '0x39FE001F'
$PR_SENDER_SMTP = $TAG + '0x5D01001F'
$PR_FROM = $TAG + '0x0042001F'
$PR_TO = $TAG + '0x0E04001F'
$PR_CC = $TAG + '0x0E03001F'
$PR_DELIVERED = $TAG + '0x0E060040'
$CONTENT_CLASS = 'http://schemas.microsoft.com/mapi/string/{00020386-0000-0000-C000-000000000046}/content-class'

$script:app = $null

# Pictures travel to phones. A large one is scaled so its longest edge is at most $edge, but a long strip, as a chat that was
# captured whole, only so far that its text can still be read. A PNG that is heavy for its size is a photo or screenshot and
# becomes JPEG. GIFs are left alone, since they may move. Returns the file to send.
function Shrink-Image($file, $edge) {
  $bytes = (Get-Item -LiteralPath $file).Length
  if ($bytes -lt 120000) { return $file }
  $source = $small = $g = $null
  try {
    Add-Type -AssemblyName System.Drawing
    $source = [Drawing.Image]::FromFile($file)
    if ($source.RawFormat.Guid -eq [Drawing.Imaging.ImageFormat]::Gif.Guid) { return $file }
    $png = $source.RawFormat.Guid -eq [Drawing.Imaging.ImageFormat]::Png.Guid
    $photo = (-not $png) -or (($bytes / ($source.Width * $source.Height)) -gt 0.6)
    $scale = [Math]::Min(1.0, $edge / [Math]::Min([Math]::Max($source.Width, $source.Height), 2.4 * [Math]::Min($source.Width, $source.Height)))
    if ($scale -ge 1.0 -and -not ($png -and $photo)) { return $file }
    # A phone's upright photo is stored lying down with a note how to turn it. The smaller copy has no notes.
    if ($source.PropertyIdList -contains 0x0112) {
      $turn = @{ 2 = 'RotateNoneFlipX'; 3 = 'Rotate180FlipNone'; 4 = 'Rotate180FlipX'; 5 = 'Rotate90FlipX'
        6 = 'Rotate90FlipNone'; 7 = 'Rotate270FlipX'; 8 = 'Rotate270FlipNone' }[[int]$source.GetPropertyItem(0x0112).Value[0]]
      if ($turn) { $source.RotateFlip($turn) }
    }
    $w = [Math]::Max(1, [int][Math]::Round($source.Width * $scale))
    $h = [Math]::Max(1, [int][Math]::Round($source.Height * $scale))
    $small = New-Object Drawing.Bitmap $w, $h
    $g = [Drawing.Graphics]::FromImage($small)
    if ($photo) { $g.Clear([Drawing.Color]::White) }
    $g.InterpolationMode = 'HighQualityBicubic'
    $g.PixelOffsetMode = 'HighQuality'
    $g.DrawImage($source, 0, 0, $w, $h)
    $out = $file + '-small'
    if ($photo) {
      $quality = New-Object Drawing.Imaging.EncoderParameters 1
      $quality.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality), ([long]82)
      $small.Save($out, ([Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }), $quality)
    } else { $small.Save($out, [Drawing.Imaging.ImageFormat]::Png) }
    if ((Get-Item -LiteralPath $out).Length -lt $bytes) { return $out }
    return $file
  } catch {
    return $file
  } finally {
    foreach ($used in $g, $small, $source) { if ($used) { $used.Dispose() } }
  }
}

function Open-Outlook { return New-Object -ComObject Outlook.Application }

# PowerShell makes nothing of an error while it reads a property. An Outlook that was closed since has no session, then, and
# one that was opened again is found here, before anything has changed. One that answers nobody, as while it asks something on
# the screen of the PC, has none either.
function Get-Session {
  $session = $script:app.Session
  if (-not $session) {
    $script:app = Open-Outlook
    $session = $script:app.Session
    if (-not $session) { throw 'NO_SESSION' }
  }
  return $session
}

# Outlook went away while it was asked: a method, unlike a property, answers with an RPC error.
function Test-Disconnected($err) {
  for ($e = $err.Exception; $e; $e = $e.InnerException) {
    if ($e.HResult -in -2147023174, -2147417848, -2147023170, -2147417842) { return $true }
  }
  return $false
}

# Asked last, for what there always is: an Outlook that went away meanwhile gave nothing for the rest, which must not look as if there were nothing.
function Assert-Read($always) { if (-not $always) { throw (New-Object Runtime.InteropServices.COMException 'gone', -2147023174) } }

function To-Utc($value) {
  try {
    $d = [DateTime]$value
    if ($d.Year -ge 4000 -or $d.Year -lt 1980) { return $null }
    return [DateTime]::SpecifyKind($d, [DateTimeKind]::Local).ToUniversalTime().ToString('o')
  } catch { return $null }
}

function Get-Folder($id, $storeId) {
  $ns = Get-Session
  if (-not $id) { return $ns.GetDefaultFolder(6) }
  if ($storeId) { return $ns.GetFolderFromID($id, $storeId) }
  return $ns.GetFolderFromID($id)
}

function Get-MailItem($id, $storeId) {
  if ($storeId) { return (Get-Session).GetItemFromID($id, $storeId) }
  return (Get-Session).GetItemFromID($id)
}

# ---- people ----

# The message usually says a person's address itself. Asking the company address book may cross the network.
function Get-Smtp($holder, $tag, $property) {
  try { $smtp = [string]$holder.PropertyAccessor.GetProperty($tag); if ($smtp -like '*@*') { return $smtp } } catch { }
  $entry = $holder.$property
  try { $user = $entry.GetExchangeUser(); if ($user) { return [string]$user.PrimarySmtpAddress } } catch { }
  try { $smtp = [string]$entry.PropertyAccessor.GetProperty($PR_SMTP); if ($smtp) { return $smtp } } catch { }
  try { return [string]$entry.Address } catch { return '' }
}

function Get-SenderAddress($mail) {
  $address = Get-Smtp $mail $PR_SENDER_SMTP 'Sender'
  if ($address) { return $address }
  return [string]$mail.SenderEmailAddress
}

function Get-Recipients($mail) {
  $people = @{ 1 = @(); 2 = @(); 3 = @() }
  foreach ($r in $mail.Recipients) { $people[[int]$r.Type] += @{ name = [string]$r.Name; address = (Get-Smtp $r $PR_SMTP 'AddressEntry') } }
  return $people
}

# ---- folders ----

# Walking all folders asks Outlook some thousand questions. They are kept, and only their unread counts asked again.
# For a script without public folders (a.private), and with the number of messages (a.totals).
$script:kept = $null
function Op-Folders($a) {
  $ns = Get-Session
  $known = $script:kept
  if ($known -and [object]::ReferenceEquals($known.app, $script:app) -and $known.until -gt [DateTime]::UtcNow) {
    # One that was deleted since does not tell its count any more.
    foreach ($pair in $known.pairs) { $pair[0].unread = $pair[1].UnReadItemCount; if ($null -eq $pair[0].unread) { $known = $null; break } }
    if ($known) { return @{ folders = $known.rows } }
  }
  $kinds = @{}
  foreach ($pair in @(@(6, 'inbox'), @(5, 'sent'), @(16, 'drafts'), @(3, 'deleted'), @(23, 'junk'), @(4, 'outbox'), @(20, 'sync'))) {
    try { $kinds[$ns.GetDefaultFolder($pair[0]).EntryID] = $pair[1] } catch { }
  }
  $inboxStore = $ns.GetDefaultFolder(6).StoreID
  $rows = New-Object System.Collections.ArrayList
  $pairs = New-Object System.Collections.ArrayList
  $stores = foreach ($s in $ns.Stores) {
    if ($a.private -and $s.ExchangeStoreType -eq 2) { continue }
    @{ id = $s.StoreID; store = $s }
  }
  # The mailbox with the default Inbox first, then the other stores as Outlook lists them.
  foreach ($s in @($stores | Where-Object { $_.id -eq $inboxStore }) + @($stores | Where-Object { $_.id -ne $inboxStore })) {
    try { $root = $s.store.GetRootFolder() } catch { continue }
    [void]$rows.Add(@{ id = $root.EntryID; storeId = $s.id; name = [string]$s.store.DisplayName; depth = 0; unread = 0; kind = 'store'; mailbox = ($s.id -eq $inboxStore) })
    Add-Folders $root 1 $s.id $a.totals
  }
  Assert-Read $script:app.Session
  $script:kept = @{ app = $script:app; until = [DateTime]::UtcNow.AddMinutes(5); rows = $rows.ToArray(); pairs = $pairs }
  return @{ folders = $script:kept.rows }
}

# Adds to $rows and $pairs of Op-Folders.
function Add-Folders($parent, $depth, $storeId, $totals) {
  foreach ($f in $parent.Folders) {
    if ($f.DefaultItemType -ne 0) { continue }
    $id = $f.EntryID
    $unread = $f.UnReadItemCount
    $row = @{ id = $id; storeId = $storeId; name = [string]$f.Name; depth = $depth; unread = [int]$unread; kind = $(if ($kinds.ContainsKey($id)) { $kinds[$id] } else { 'other' }) }
    # A folder that will not tell its count is not asked again.
    if ($null -ne $unread) { [void]$pairs.Add(@($row, $f)) }
    if ($totals) { $row.total = [int]$f.Items.Count }
    [void]$rows.Add($row)
    Add-Folders $f ($depth + 1) $storeId $totals
  }
}

# ---- lists ----

# The condition for messages with any of the words in any of the fields.
function Like-Any($words, $fields) {
  $parts = foreach ($word in $words) {
    $q = ([string]$word).Replace("'", "''").Replace('[', '[[]').Replace('%', '[%]').Replace('_', '[_]')
    foreach ($field in $fields) { '"urn:schemas:httpmail:' + $field + '" LIKE ''%' + $q + '%''' }
  }
  return '(' + ($parts -join ' OR ') + ')'
}

function Get-Filter($conditions, $unread) {
  if ($unread) { $conditions += '"urn:schemas:httpmail:read" = 0' }
  if ($conditions) { return '@SQL=' + ($conditions -join ' AND ') }
  return ''
}

# A folder's messages, newest first, before any of them is read.
function Open-Table($folder, $filter) {
  $table = if ($filter) { $folder.GetTable($filter) } else { $folder.GetTable() }
  $columns = $table.Columns
  $columns.RemoveAll()
  # Some stores (old .pst files) lack a column; such a column is left out.
  $col = @{}
  foreach ($c in 'EntryID', 'Subject', 'SenderName', 'ReceivedTime', 'UnRead', 'MessageClass', 'Importance', 'To', $PR_HASATTACH, $CONTENT_CLASS, $PR_PREVIEW, 'SentOn') {
    try { [void]$columns.Add($c); $col[$c] = $col.Count } catch { }
  }
  $table.Sort('[ReceivedTime]', $true)
  return @{ table = $table; columns = $col; total = $table.GetRowCount() }
}

function Read-Rows($open, $take) {
  $col = $open.columns
  $rows = $open.table.GetArray($take)
  for ($i = 0; $i -lt $rows.GetLength(0); $i++) {
    $row = @{}
    foreach ($c in $col.Keys) { $row[$c] = $rows[$i, $col[$c]] }
    $class = [string]$row.MessageClass
    $received = To-Utc $row.ReceivedTime
    if (-not $received) { $received = To-Utc $row.SentOn }
    @{
      id = $row.EntryID
      subject = [string]$row.Subject
      from = [string]$row.SenderName
      to = [string]$row.To
      received = $received
      unread = [bool]$row.UnRead
      importance = [int]$row.Importance
      hasAttachments = [bool]$row[$PR_HASATTACH]
      protected = ($row[$CONTENT_CLASS] -like '*rpmsg*' -or $class -like 'IPM.Note.rpmsg*' -or $class -like 'IPM.Note.SMIME*')
      kind = $class
      preview = [string]$row[$PR_PREVIEW]
    }
  }
}

function Op-List($a) {
  $folder = Get-Folder $a.folderId $a.storeId
  # A mail has all the words of one of the parts between the commas.
  $parts = @(foreach ($part in ([string]$a.query).Split(',')) {
    $words = @(foreach ($word in $part -split '\s+') { if ($word) { Like-Any $word 'subject', 'fromname', 'displayto' } })
    if ($words) { '(' + ($words -join ' AND ') + ')' }
  })
  $filter = Get-Filter @(if ($parts) { '(' + ($parts -join ' OR ') + ')' }) $a.unreadOnly
  $offset = [int]$a.offset
  $key = $folder.EntryID + '|' + $folder.StoreID + '|' + $filter
  # Keep one live table, never the previous page or message bodies. Only continue
  # the exact next page of an unchanged listing. A refresh always starts over.
  $open = $script:listCursor
  $script:listCursor = $null
  try { $same = $offset -gt 0 -and $open -and $open.next -eq $offset -and $open.key -ceq $key -and $open.until -gt [DateTime]::UtcNow -and $open.table.GetRowCount() -eq $open.total } catch { $same = $false }
  if (-not $same) {
    $open = Open-Table $folder $filter
    # GetArray advances the cursor. Bound temporary allocations on a random jump.
    for ($skip = $offset; $skip -gt 0 -and $offset -lt $open.total; $skip -= 200) { [void]$open.table.GetArray([Math]::Min(200, $skip)) }
  }
  $items = @(if ($offset -lt $open.total) { Read-Rows $open ([Math]::Min([int]$a.limit, $open.total - $offset)) })
  if ($items -and $offset + $items.Count -lt $open.total) {
    $open.next = $offset + $items.Count
    $open.key = $key
    $open.until = [DateTime]::UtcNow.AddSeconds(30)
    $script:listCursor = $open
  }
  $name = $folder.Name
  Assert-Read $name
  return @{ folder = @{ name = [string]$name }; total = $open.total; items = $items }
}

# For a script: the newest a.n messages of each of a.folders that have all the words, with the place of their folder in that list.
function Op-Search($a) {
  $fields = @('subject', 'fromname', 'fromemail', 'displayto', 'displaycc') + @(if ($a.body) { 'textdescription' })
  $filter = Get-Filter @(
    foreach ($word in $a.words) { if ($word) { Like-Any $word $fields } }
    if ($a.from) { Like-Any $a.from 'fromname', 'fromemail' }
  ) $a.unread
  $total = 0
  $at = -1
  $items = @(foreach ($f in $a.folders) {
    $at++
    try {
      $folder = Get-Folder $f.id $f.storeId
      $open = Open-Table $folder $filter
      $total += $open.total
      if ($open.total) { Read-Rows $open ([Math]::Min([int]$a.n, $open.total)) | ForEach-Object { $_.folder = $at; $_.storeId = $folder.StoreID; $_ } }
    } catch { if (Test-Disconnected $_) { throw } }
  })
  return @{ total = $total; items = $items }
}

# ---- one message ----

# What was dragged into a text of the old kind has no file name.
function Get-FileName($x) { foreach ($name in $x.att.FileName, $x.att.DisplayName, "attachment-$($x.index)") { if ($name) { return [string]$name } } }

# A picture is part of the text when the text names its content ID (read as in features/mail/server/html.ts).
function Get-Attachments($mail, $html) {
  $index = 0
  $named = @{}
  foreach ($m in [regex]::Matches($html, 'cid:([^"''\s)>&]+)', 'IgnoreCase')) { foreach ($cid in $m.Groups[1].Value, [Uri]::UnescapeDataString($m.Groups[1].Value)) { $named[$cid.Trim().Trim('<', '>')] = $true } }
  foreach ($att in $mail.Attachments) {
    $index++
    $cid = ''
    if ($named.Count) { try { $cid = ([string]$att.PropertyAccessor.GetProperty($PR_ATTACH_CONTENT_ID)).Trim().Trim('<', '>') } catch { } }
    $shown = $named.ContainsKey($cid)
    $hidden = $false
    if (-not $shown) { try { $hidden = [bool]$att.PropertyAccessor.GetProperty($PR_ATTACHMENT_HIDDEN) } catch { } }
    @{ index = $index; att = $att; cid = $cid; shown = $shown; inline = ($shown -or $hidden) }
  }
}

# An invitation has no To and CC in the object model, a report that a mail did not arrive no sender and no time either.
function Get-Told($mail, $property, $tag) {
  $value = $mail.$property
  if ($null -eq $value) { try { $value = $mail.PropertyAccessor.GetProperty($tag) } catch { } }
  return [string]$value
}

# For a script (a.plain) the text without pictures, for the app the HTML, or the text when there is none.
function Op-Get($a) {
  $mail = Get-MailItem $a.id $a.storeId
  $html = [string]$mail.HTMLBody
  $text = if ($a.plain -or -not $html) { [string]$mail.Body } else { '' }
  $found = @(Get-Attachments $mail $html)
  $sensitivity = $mail.Sensitivity
  $received = To-Utc $mail.ReceivedTime
  if (-not $received) { $received = To-Utc $mail.SentOn }
  # This one is in UTC.
  if (-not $received) { try { $received = To-Utc ([DateTime]$mail.PropertyAccessor.GetProperty($PR_DELIVERED)).ToLocalTime() } catch { } }
  $wasUnread = [bool]$mail.UnRead
  $result = @{
    id = $a.id
    subject = [string]$mail.Subject
    from = @{ name = (Get-Told $mail 'SenderName' $PR_FROM); address = (Get-SenderAddress $mail) }
    to = (Get-Told $mail 'To' $PR_TO)
    cc = (Get-Told $mail 'CC' $PR_CC)
    received = $received
    wasUnread = $wasUnread
    importance = [int]$mail.Importance
    protected = [int]$mail.Permission -ne 0
    sensitivity = $(if ($sensitivity -in 0, 1, 2, 3) { [int]$sensitivity } else { $null })
    kind = [string]$mail.MessageClass
    attachments = @(foreach ($x in $found) {
      if (-not $x.inline) { @{ index = $x.index; name = (Get-FileName $x); size = [long]$x.att.Size } }
    })
  }
  if ($a.markRead -and $wasUnread) {
    try { $mail.UnRead = $false; $mail.Save(); $result.folderId = [string]$mail.Parent.EntryID } catch { }
  }
  $result.unread = [bool]$mail.UnRead
  $result.text = $text
  if ($mail.Sent -eq $false) { $result.draft = [string](To-Utc $mail.LastModificationTime) }
  Assert-Read $mail.MessageClass
  if ($a.plain) { return $result }
  return $result + @{ html = $html; inline = @(foreach ($x in $found) { if ($x.shown) { @{ index = $x.index; cid = $x.cid } } }) }
}

# Saves the attachments a.indexes, or without them all that are not part of the text. One of several that Outlook will not
# give out keeps no other from being saved, and says why.
function Op-Save($a) {
  $mail = Get-MailItem $a.id $a.storeId
  $want = @($a.indexes)
  $found = @(if ($want) { $i = 0; foreach ($att in $mail.Attachments) { $i++; if ($want -contains $i) { @{ index = $i; att = $att } } } }
    else { Get-Attachments $mail ([string]$mail.HTMLBody) | Where-Object { -not $_.inline } })
  [void](New-Item -ItemType Directory -Force -Path $a.dir)
  $taken = @{}
  return ,@(foreach ($x in $found) {
    $name = Get-FileName $x
    foreach ($c in [IO.Path]::GetInvalidFileNameChars()) { $name = $name.Replace([string]$c, '_') }
    # Windows leaves these out of a name, and nobody finds the file under the one it was to have.
    $name = $name.TrimEnd('.', ' ')
    # Outlook refuses paths of 260 characters. A number may still go behind the name.
    $max = [Math]::Max(1, 253 - $a.dir.Length)
    $end = [IO.Path]::GetExtension($name)
    $room = $max - $end.Length
    if ($name.Length -gt $max) {
      $name = if ($room -gt 0) { $name.Substring(0, $room).TrimEnd('.', ' ') + $end } else { $name.Substring(0, $max).TrimEnd('.', ' ') }
    }
    $name = $name.TrimEnd('.', ' ')
    # Half of a letter, as the cut may leave it, does not travel: the file would not be found under the name that arrives.
    $name = $name -replace '[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]', '_'
    if (-not $name) { $name = "attachment-$($x.index)" }
    # A name of its own is a device, whatever stands behind it.
    $name = $name -replace '^(con|prn|aux|nul|com\d|lpt\d)(?=\s*(\.|$))', '_$1'
    $path = Join-Path $a.dir $name
    # One mail can hold a name twice, and a file that is not from here is never overwritten.
    for ($n = 2; $taken.ContainsKey($path) -or (-not $a.overwrite -and (Test-Path -LiteralPath $path)); $n++) {
      $path = Join-Path $a.dir ([IO.Path]::GetFileNameWithoutExtension($name) + ' (' + $n + ')' + [IO.Path]::GetExtension($name))
    }
    $taken[$path] = $true
    $finalName = [IO.Path]::GetFileName($path)
    try { $x.att.SaveAsFile($path) } catch { if ($found.Count -eq 1 -or (Test-Disconnected $_)) { throw }; @{ name = $finalName; error = $_.Exception.Message }; continue }
    @{ path = $path; name = $finalName; size = (Get-Item -LiteralPath $path).Length }
  })
}

# ---- writing ----

function New-Answer($to) {
  $source = Get-MailItem $to.id $to.storeId
  switch ([string]$to.mode) {
    'reply' { return $source, $source.Reply() }
    'replyAll' { return $source, $source.ReplyAll() }
    'forward' { return $source, $source.Forward() }
    default { throw ('unknown mode ' + $to.mode) }
  }
}

function Op-Prepare($a) {
  $source, $draft = New-Answer $a
  $people = Get-Recipients $draft
  $files = @(Get-Attachments $draft ([string]$draft.HTMLBody) | Where-Object { -not $_.inline })
  $result = @{ to = $people[1]; cc = $people[2]; subject = [string]$draft.Subject; attachments = $files.Count }
  Assert-Read $draft.MessageClass
  # Never saved, so it leaves no draft behind.
  try { $draft.Close(1) } catch { }
  return $result
}

function Get-Policies {
  $dir = Join-Path $env:LOCALAPPDATA 'Microsoft\MSIPC\Templates'
  foreach ($file in Get-ChildItem -LiteralPath $dir -File -Filter 'TMPV2-*' -ErrorAction SilentlyContinue) {
    $xml = [IO.File]::ReadAllText($file.FullName)
    if ($xml -match '<DESCRIPTOR><OBJECT><ID [^>]*>(\{[a-f0-9-]{36}\})</ID><NAME>LCID \d+:NAME ([^:<]+):DESCRIPTION ([^;<]*)') {
      @{ id = $Matches[1]; name = $Matches[2]; description = $Matches[3] }
    }
  }
}

# a.policy is 'normal', 'inherit' (what the original has) or the id of a company policy.
function Set-Policy($mail, $source, $policy) {
  $locked = [int]$mail.Permission -ne 0 -or ($source -and [int]$source.Permission -ne 0)
  if ($policy -eq 'inherit') {
    if (-not $source -or [int]$source.Permission -eq 0 -or $source.Permission -ne $mail.Permission -or
        $source.PermissionTemplateGuid -ne $mail.PermissionTemplateGuid) { throw 'POLICY_FAILED' }
  } elseif ($locked) {
    throw 'POLICY_LOCKED'
  } elseif ($policy -ne 'normal') {
    if (-not (Get-Policies | Where-Object { $_.id -eq $policy })) { throw 'POLICY_FAILED' }
    $mail.PermissionTemplateGuid = $policy
    if ($mail.Permission -ne 2 -or $mail.PermissionTemplateGuid -ne $policy) { throw 'POLICY_FAILED' }
  }
}

function Resolve-Recipients($mail) {
  if ($mail.Recipients.Count -eq 0) { throw 'NO_RECIPIENTS' }
  if ($mail.Recipients.ResolveAll()) { return }
  $bad = foreach ($r in $mail.Recipients) { if (-not $r.Resolved) { [string]$r.Name } }
  throw ('UNRESOLVED:' + ($bad -join '; '))
}

# The address book finds somebody for a few letters too, and only the user can say whether that is who was meant.
function Assert-Chosen($added) {
  foreach ($one in $added) {
    if ($one.name -match '@[^\s@]+\.' -or ([string]$one.who.AddressEntry.Name).Trim() -eq $one.name.Trim()) { continue }
    throw ('GUESSED:' + $one.name + '=' + $one.who.Name + ' <' + (Get-Smtp $one.who $PR_SMTP 'AddressEntry') + '>')
  }
}

# The text of an answer with the original in it.
function Get-Quote($mail) {
  $html = [string]$mail.HTMLBody
  if ($html) { return $html }
  $text = [string]$mail.Body
  if (-not $text) { throw 'NO_QUOTE' }
  return '<html><body>' + ([Net.WebUtility]::HtmlEncode($text) -replace "`r?`n", '<br>') + '</body></html>'
}

# Text goes where the user would type: under a greeting that opens the signature (reply
# signatures here start with one), otherwise at the top, above the signature.
function Insert-Text($html, $lines) {
  $sig = $html.IndexOf('_MailAutoSig')
  if ($sig -ge 0) {
    $p = $html.LastIndexOf('<p', $sig, [StringComparison]::OrdinalIgnoreCase)
    $end = $html.IndexOf('</p>', $sig, [StringComparison]::OrdinalIgnoreCase)
    if ($p -ge 0 -and $end -gt $sig) {
      $first = [Net.WebUtility]::HtmlDecode([regex]::Replace($html.Substring($p, $end - $p), '<[^>]+>', '')).Trim()
      $hello = [string][char]0xC548 + [char]0xB155
      if ($first.StartsWith($hello) -or $first -match '^(hello|hi|dear)\b' -or ($first.Length -lt 40 -and $first.EndsWith(','))) {
        return $html.Insert($end + 4, '<p class=MsoNormal><span style="font-size:10.0pt">&nbsp;<br>' + $lines + '</span></p>')
      }
    }
  }
  return Insert-Top $html ('<p class=MsoNormal><span style="font-size:10.0pt">' + $lines + '<br>&nbsp;</span></p>')
}

function Insert-Top($html, $fragment) {
  $m = [regex]::Match($html, '<body[^>]*>', 'IgnoreCase')
  return $html.Insert($m.Index + $m.Length, $fragment)
}

# A message as the user wrote it, neither saved nor sent. The app gives all recipients (an answer's own are
# replaced); a script (a.sig given) only further ones, and may want the signature.
function New-Message($a) {
  $source = $null
  if ($a.replyTo) { $source, $mail = New-Answer $a.replyTo } else { [void](Get-Session); $mail = $script:app.CreateItem(0) }
  $cli = $null -ne $a.sig
  try {
    if ($a.sig) { [void]$mail.GetInspector }
    while (-not $cli -and $mail.Recipients.Count -gt 0) { [void]$mail.Recipients.Remove(1) }
    $added = @(foreach ($pair in @(@($a.to, 1), @($a.cc, 2), @($a.bcc, 3))) {
      foreach ($name in $pair[0]) { if ($name) { $who = $mail.Recipients.Add([string]$name); $who.Type = $pair[1]; @{ name = [string]$name; who = $who } } }
    })
    if ($null -ne $a.subject) { $mail.Subject = [string]$a.subject }
    if (-not $cli) {
      $mail.HTMLBody = if ($source) { Insert-Top (Get-Quote $mail) ([string]$a.html) } else { '<html><body>' + $a.html + '</body></html>' }
    } elseif ($a.html) { $mail.HTMLBody = Insert-Text $(if ($source) { Get-Quote $mail } else { [string]$mail.HTMLBody }) ([string]$a.html) }
    foreach ($path in $a.attachments) { if ($path) { [void]$mail.Attachments.Add([string]$path) } }
    if ($cli -and $a.draft) { [void]$mail.Recipients.ResolveAll() }
    elseif ($a.draft) { foreach ($one in $added) { if ($one.name.Contains('@')) { [void]$one.who.Resolve() } } }
    else { Resolve-Recipients $mail; Assert-Chosen $added }
    if ($a.policy) {
      try { Set-Policy $mail $source ([string]$a.policy) }
      catch { throw $(if ($_.Exception.Message -eq 'POLICY_LOCKED') { 'POLICY_LOCKED' } else { 'POLICY_FAILED' }) }
    }
    return $mail
  } catch {
    # Closed without saving, or Outlook could keep a draft of it.
    try { [void]$mail.Close(1) } catch { }
    throw
  }
}

function Op-Send($a) {
  if (-not $a.draft -and -not $a.policy) { throw 'POLICY_REQUIRED' }
  $mail = New-Message $a
  if ($a.draft) { $mail.Save() } else { $mail.Send() }
  foreach ($one in $a.replaces) { Remove-Draft $one }
  # A draft can be thrown away again by its name, or gone on with.
  if ($a.draft) { return @{ sent = $false; id = [string]$mail.EntryID; changed = [string](To-Utc $mail.LastModificationTime) } }
  return @{ sent = $true }
}

# The draft that a mail went on from. One that was changed on the PC since stays: that is nowhere else. Exchange itself touches a draft right after it was saved.
function Remove-Draft($a) {
  try {
    $draft = Get-Draft $a
    if (([DateTime](To-Utc $draft.LastModificationTime) - [DateTime]$a.changed).TotalSeconds -lt 60) { $draft.Delete() }
  } catch { }
}

function Op-Discard($a) {
  Remove-Draft $a
  return @{ ok = $true }
}

# ---- drafts of a script: 'draft' only saves one, 'sendDraft' sends one and nothing else ----

function Op-Draft($a) {
  $mail = New-Message $a
  $mail.Save()
  $people = @(foreach ($r in $mail.Recipients) {
    @{ type = [int]$r.Type; name = [string]$r.Name; resolved = [bool]$r.Resolved; smtp = $(if ($r.Resolved) { Get-Smtp $r $PR_SMTP 'AddressEntry' } else { '' }) }
  })
  $files = @(Get-Attachments $mail ([string]$mail.HTMLBody) | Where-Object { -not $_.inline } | ForEach-Object { @{ name = (Get-FileName $_); size = [long]$_.att.Size } })
  $policy = ''
  try {
    if ([int]$mail.Permission -ne 0) {
      $policy = [string]$mail.PermissionTemplateGuid
      Get-Policies | Where-Object { $_.id -eq $policy } | ForEach-Object { $policy = $_.name }
    }
  } catch { }
  $result = @{ id = $mail.EntryID; store = $mail.Parent.StoreID; subject = [string]$mail.Subject; recipients = $people; attachments = $files; policy = $policy; body = [string]$mail.Body }
  Assert-Read $mail.MessageClass
  try { $mail.Close(0) } catch { }
  return $result
}

function Get-Draft($a) {
  $mail = Get-MailItem $a.id $a.storeId
  $draft = $false
  try { $draft = -not $mail.Sent -and $mail.Parent.EntryID -eq (Get-Session).GetDefaultFolder(16).EntryID } catch { }
  if (-not $draft) { throw 'NOTDRAFT' }
  return $mail
}

function Op-SendDraft($a) {
  $mail = Get-Draft $a
  Resolve-Recipients $mail
  $info = @{ subject = [string]$mail.Subject; to = [string]$mail.To; cc = [string]$mail.CC }
  $mail.Send()
  return $info
}

function Op-DropDraft($a) {
  $mail = Get-Draft $a
  $info = @{ subject = [string]$mail.Subject }
  $mail.Delete()
  return $info
}

# ---- tidying up ----

# Marks, deletes or moves several messages. One that fails is counted and the rest go on.
# Moving gives a message a new id, so the reply says where each one came from and what it is called now.
function Op-Arrange($a) {
  $ns = Get-Session
  $action = [string]$a.action
  $target = if ($action -eq 'move') { Get-Folder $a.folderId $a.storeId }
  $reason = ''
  $done = @(foreach ($item in $a.items) {
    try {
      $mail = Get-MailItem $item.id
      Assert-Read $mail.MessageClass
      $row = @{ id = $item.id }
      if ($action -in 'read', 'unread') {
        $unread = $action -eq 'unread'
        if ([bool]$mail.UnRead -ne $unread) { $mail.UnRead = $unread; $mail.Save() }
        $row
        continue
      }
      $from = $mail.Parent
      $to = $target
      if ($action -eq 'restore') { $to = Get-Folder $item.folderId $item.storeId }
      if ($action -eq 'delete') {
        # Deleted Items, as in Outlook. Some data files have none.
        try { $to = $from.Store.GetDefaultFolder(3) } catch { $to = $null }
        if (-not $to -or $ns.CompareEntryIDs($to.EntryID, $from.EntryID)) {
          if (-not $a.forever) { $reason = 'forever'; continue }
          $mail.Delete()
          $row
          continue
        }
      }
      if (-not $ns.CompareEntryIDs($to.EntryID, $from.EntryID)) {
        $row.folderId = $from.EntryID
        $row.storeId = $from.StoreID
        $moved = $mail.Move($to)
        if ($moved) { $row.now = [string]$moved.EntryID }
      }
      $row
    } catch {
      if (-not $reason) { $reason = [string]$_.Exception.Message }
    }
  })
  return @{ done = $done; reason = $reason }
}

function Op-Sync($a) {
  $script:kept = $null
  (Get-Session).SendAndReceive($false)
  return @{ ok = $true }
}

function Op-Status {
  $unread = (Get-Folder).UnReadItemCount
  Assert-Read ($null -ne $unread)
  return @{ unread = [int]$unread }
}
function Op-Policies { return ,@(Get-Policies) }
function Op-Shrink($a) { return @{ file = (Shrink-Image $a.file $a.edge) } }

# What must not happen twice is never asked again after a lost connection.
$ONCE = 'send', 'arrange', 'save', 'draft', 'sendDraft', 'dropDraft'

# "op": "list" is Op-List.
function Invoke-Op($op, $a) {
  if ($op -notin 'list', 'folders', 'status', 'policies', 'prepare', 'save', 'shrink') { $script:listCursor = $null }
  return & ('Op-' + $op) $a
}

$utf8 = New-Object Text.UTF8Encoding $false
$reader = New-Object IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$writer = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$writer.AutoFlush = $true
$requestsSinceGC = 0
while ($null -ne ($line = $reader.ReadLine())) {
  $request = $line | ConvertFrom-Json
  try {
    try { $result = Invoke-Op $request.op $request.args } catch {
      if (-not (Test-Disconnected $_)) { throw }
      $script:app = $script:kept = $script:listCursor = $null
      if ($request.op -in $ONCE) { throw }
      $result = Invoke-Op $request.op $request.args
    }
    $reply = @{ id = $request.id; result = $result }
  } catch {
    $reply = @{ id = $request.id; error = $(if (Test-Disconnected $_) { 'DISCONNECTED' } else { $_.Exception.Message }); hresult = $_.Exception.HResult }
  }
  $writer.WriteLine(($reply | ConvertTo-Json -Compress -Depth 8))
  # Do not retain the previous message or attachments while idle.
  $line = $request = $result = $reply = $null
  $requestsSinceGC++
  if ($requestsSinceGC -ge 12) { [GC]::Collect(); $requestsSinceGC = 0 }
}
