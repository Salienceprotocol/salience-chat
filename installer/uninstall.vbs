' Uninstalls the LocalAIData Salience Chat AI bridge (Apps & features / Start uninstall).
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
If MsgBox("Remove the LocalAIData Salience Chat AI bridge from this PC?" & vbCrLf & vbCrLf & _
  "Your chats and memories are stored in Chrome and are not deleted. To delete them, export a backup if you want one, then remove the extension in chrome://extensions.", _
  vbYesNo + vbQuestion, "LocalAIData Salience Chat") <> vbYes Then WScript.Quit
sh.Run """" & dir & "\bridge\node\node.exe"" """ & dir & "\installer\setup.js"" --uninstall --quiet", 0, True
MsgBox "The AI bridge was removed.", 64, "LocalAIData Salience Chat"
