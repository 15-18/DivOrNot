; При удалении программы убрать её из автозапуска (при обновлении программа сама пропишется заново)
!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "local.divornot"
!macroend
