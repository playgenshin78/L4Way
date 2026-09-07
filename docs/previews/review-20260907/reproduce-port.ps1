# Adds an assertion through Go's overlay without modifying production code or tests.
$ErrorActionPreference = 'Stop'
$reviewRoot = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$reviewCache = Join-Path $reviewRoot '.cache/review'
New-Item -ItemType Directory -Force $reviewCache | Out-Null
$reviewSource = Join-Path $reviewRoot 'internal/controller/management/server_test.go'
$reviewCopy = Join-Path $reviewCache 'server_test.go'
$reviewText = [IO.File]::ReadAllText($reviewSource)
$reviewNeedle = 'if deleting.status != http.StatusAccepted ||'
if (($reviewText.Split($reviewNeedle).Length - 1) -ne 1) { throw 'Review baseline changed; inspect the insertion point.' }
$reviewAssertion = @'
var reviewEnvelope struct { Data struct { Operation cleanupOperationView `json:"cleanup_task"` } `json:"data"` }
	if err := json.Unmarshal(deleting.body, &reviewEnvelope); err != nil { t.Fatal(err) }
	t.Logf("REVIEW tenant DELETE response: %s", deleting.body)
	if reviewEnvelope.Data.Operation.AccessEndpoint.Port == 0 { t.Error("REVIEW: tenant DELETE returns public access port 0") }
	if deleting.status != http.StatusAccepted ||
'@
[IO.File]::WriteAllText($reviewCopy, $reviewText.Replace($reviewNeedle, $reviewAssertion))
$reviewMap = @{ Replace = @{ $reviewSource = $reviewCopy } } | ConvertTo-Json -Depth 4
$reviewOverlay = Join-Path $reviewCache 'overlay.json'
[IO.File]::WriteAllText($reviewOverlay, $reviewMap)
$reviewPreviousCache = $env:GOCACHE
Push-Location $reviewRoot
try {
    $env:GOCACHE = Join-Path $reviewRoot '.tmp-gocache'
    go test -overlay $reviewOverlay ./internal/controller/management -run TestManagementOwnerTenantAuthorizationAndCSRF -count=1 -v
    $reviewExit = $LASTEXITCODE
} finally {
    $env:GOCACHE = $reviewPreviousCache
    Pop-Location
}
# On baseline 4f830e2 the added assertion fails, showing a real tenant DELETE response.
exit $reviewExit
