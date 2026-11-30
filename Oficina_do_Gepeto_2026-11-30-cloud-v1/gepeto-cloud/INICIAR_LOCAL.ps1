param(
  [int]$Porta = 8080,
  [string]$Usuario = 'gestor',
  [Parameter(Mandatory = $true)]
  [string]$Senha
)

$env:PORT = [string]$Porta
$env:APP_USERNAME = $Usuario
$env:APP_PASSWORD = $Senha
$env:DATA_DIR = Join-Path $PSScriptRoot 'data'
$env:STATIC_DIR = Join-Path (Split-Path $PSScriptRoot -Parent) 'alado-web'
$env:OUTPUTS_DIR = Join-Path (Split-Path $PSScriptRoot -Parent) 'outputs'

Write-Host "Oficina do Gepeto: http://localhost:$Porta"
Write-Host 'Para encerrar, pressione Ctrl+C.'
node (Join-Path $PSScriptRoot 'server.js')
