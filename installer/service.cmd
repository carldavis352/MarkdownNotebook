@echo off
rem Installs or removes the Markdown Notebook Windows service (docs/install.md). Run as administrator:
rem the installer does that when its "Windows service" option is chosen, and the uninstaller to remove it.
rem   service.cmd install     asks which Windows account runs it, then installs and starts it
rem   service.cmd uninstall   stops and removes it
rem   service.cmd stop, start (the installer stops it while it replaces the files of an update)
setlocal
set "WINSW=%~dp0MarkdownNotebookService.exe"
if /i "%~1"=="install" goto install
if /i "%~1"=="uninstall" goto uninstall
if /i "%~1"=="start" goto start
if /i "%~1"=="stop" goto stop
echo usage: service.cmd install^|uninstall^|start^|stop
exit /b 2

:install
echo Markdown Notebook will run as a Windows service, under your own Windows account,
echo so it can reach your notes and settings. Type your account, such as .\yourname
echo (or MicrosoftAccount\you@example.com if you sign in with a Microsoft account), and its password,
echo then Y to let it run as a service. Windows keeps the password: it is not written to any file.
echo.
"%WINSW%" install /p
if errorlevel 1 goto failed
"%WINSW%" start
if errorlevel 1 goto failed
exit /b 0

:uninstall
"%WINSW%" stopwait
"%WINSW%" uninstall
exit /b 0

:start
"%WINSW%" start
if errorlevel 1 goto failed
exit /b 0

:stop
"%WINSW%" stopwait
exit /b 0

:failed
echo.
echo The service could not be set up. Markdown Notebook still works from its icon in the notification area.
pause
exit /b 1
