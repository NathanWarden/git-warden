@echo off
rem Opens a folder or branch in Git Warden.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\git-warden.exe" "%~dp0app.asar\dist\cli.cjs" %*
