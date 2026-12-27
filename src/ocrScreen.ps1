param(
  [Parameter(Mandatory = $true)]
  [string]$ImagePath
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime] | Out-Null

# 1. 하단 중앙 버튼 색상 샘플링 (마이크 버튼 vs 전송 화살표 버튼 구분)
$bmp = New-Object System.Drawing.Bitmap($ImagePath)
$w = $bmp.Width
$h = $bmp.Height
$cx = [int]($w * 0.5)
$cy = [int]($h * 0.916)
$ringY = [int]($h * 0.875)
$centerPixel = $bmp.GetPixel($cx, $cy)
$ringPixel = $bmp.GetPixel($cx, $ringY)
$bmp.Dispose()

# 2. Windows 내장 OCR 실행 (한국어 엔진이 한글+영어를 함께 인식)
$lang = New-Object Windows.Globalization.Language("ko-KR")
$ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
if ($null -eq $ocrEngine) {
  $ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}

$fileStream = [System.IO.File]::OpenRead($ImagePath)
try {
  $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($fileStream)
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $softwareBitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocrResult = Await ($ocrEngine.RecognizeAsync($softwareBitmap)) ([Windows.Media.Ocr.OcrResult])
  } finally {
    $ras.Dispose()
  }
} finally {
  $fileStream.Dispose()
}

$lines = @()
foreach ($line in $ocrResult.Lines) {
  $trimmedText = if ($line.Text) { $line.Text.Trim() } else { '' }
  if ($trimmedText.Length -gt 0 -and $line.Words.Count -gt 0) {
    $minX = [double]::MaxValue
    $minY = [double]::MaxValue
    $maxX = 0.0
    foreach ($word in $line.Words) {
      $rect = $word.BoundingRect
      if ($rect.X -lt $minX) { $minX = $rect.X }
      if ($rect.Y -lt $minY) { $minY = $rect.Y }
      $right = $rect.X + $rect.Width
      if ($right -gt $maxX) { $maxX = $right }
    }
    $lines += @{
      text = $trimmedText
      x = [Math]::Round($minX)
      y = [Math]::Round($minY)
      maxX = [Math]::Round($maxX)
    }
  }
}

$output = @{
  width = $w
  height = $h
  centerColor = @{ r = $centerPixel.R; g = $centerPixel.G; b = $centerPixel.B }
  ringColor = @{ r = $ringPixel.R; g = $ringPixel.G; b = $ringPixel.B }
  lines = $lines
}

$output | ConvertTo-Json -Depth 4 -Compress
