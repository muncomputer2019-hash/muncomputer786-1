# Windows PowerShell 5.1 Safe Sync Guide — MUN COMPUTER ERP (v1.1.0-20261205)

**Archive:** `mun-computer-erp-devils-advocate-staging-v1.1.0-20261205.zip`  
**Generated (UTC):** 2026-12-05T13:39:18Z  
**Target Environment:** Windows 10 / 11 with Windows PowerShell 5.1 (no bash syntax, no destructive Git commands, no secret prompts).

---

## 1. Complete File Inventory & Expected SHA-256 Hashes

| Status | Relative Path | Size (bytes) | Expected SHA-256 |
| :--- | :--- | ---: | :--- |
| `UPDATED` | `server/securityStore.ts` | 73,462 | `2894d2dd1707a082b3e3ff40aa935f95bec32ac108b8fa903e6482407c8af972` |
| `UPDATED` | `server/phase08/phase08Store.ts` | 110,741 | `e21d1bbdadc5e9ea98d26c7d1f85d8d766a8b512eed5b8efa14124531e32558f` |
| `UPDATED` | `server/phase08/phase08Routes.ts` | 78,027 | `320e7530418a3bc9428454d5a3fe94fb2e3b9f03bcf42fac07be25e28cc0971a` |
| `UPDATED` | `server/phase09/qaStore.ts` | 50,308 | `3fe8fa9a6f47e674bd34931b98d3bc3433551b403646f1b98fca5585254a3b81` |
| `UPDATED` | `server/app.ts` | 154,836 | `6d76d0e1116c80b9702f25483e16a0a781cd471e4c783fb59d8542517e619030` |
| `UPDATED` | `server/firestoreRepo.ts` | 157,468 | `c68f6ac0c3c5dd64ac8ac9bd2dbf8b5a6b250c5848198c200ee7ac4147eb0207` |
| `UPDATED` | `server/authRoutes.ts` | 132,085 | `d4fb1f0b1012f578f6a66014d61f0ee3a5987ba77a9bf84d1766c5dcb91600a0` |
| `UPDATED` | `server/erpRoutes.ts` | 325,795 | `6e8cd69fee25850ebb777729e7a8865e2cf6113f985dc5b82d38328095181b16` |
| `UPDATED` | `server/backup/backupRoutes.ts` | 14,600 | `af5ba7e0fa2fba84a21b27c399cf863053c79a9d28418729d5c94ddce8658195` |
| `UPDATED` | `server/captchaService.ts` | 8,503 | `0f7ac24e2d4ba53e4ddb0115537a8256bb4ebe7823e96a37f9af416c16195f36` |
| `UPDATED` | `frontend/pages/reports/ReportPrintModal.tsx` | 26,410 | `2c3a0628d249d734967f19d188e79b9715a72e3adafdfc5de2631641101a73dc` |
| `UPDATED` | `.env.example` | 2,051 | `8296bb06c645e315fa145640afeceeec4d4684d036d9e26c2f054827f5f3376d` |
| `UPDATED` | `package.json` | 2,541 | `2aeb5d36da926ba91410f0f9a2f477f4d4d984d1be2ca6c080a683c0b6b77b16` |
| `NEW` | `tests/devils_advocate_remediation.test.ts` | 45,448 | `eb2bc6311d97ee6b8c1de995f08ed093f3bc4fd99026619f4420d0b61e1e1443` |
| `REBUILT` | `api/_serverHandler.cjs` | 3,968,188 | `7182432525d586a38d37550cfa87648512729d47719be902bf4275b8f9270ac1` |
| `SUPPORTING` | `firestore.rules` | 28,577 | `c3f05f9ba195fab133f286d4c6726252d5228f7d414c676e28a18f16dcc625ad` |
| `SUPPORTING` | `DRAFT_firestore.rules` | 28,577 | `c3f05f9ba195fab133f286d4c6726252d5228f7d414c676e28a18f16dcc625ad` |
| `SUPPORTING` | `storage.rules` | 766 | `815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087` |
| `SUPPORTING` | `DRAFT_storage.rules` | 766 | `815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087` |
| `SUPPORTING` | `firebase-blueprint.json` | 72,569 | `7a75e42b6ef3854152c427f3b2a4d1f889e3c8df08701f65e5076bd5592c3174` |
| `SUPPORTING` | `eslint.config.mjs` | 262 | `4833652232b39a693e812c36c8873d1d4cf7d6a4630bfca796308d5eb4b4a659` |
| `SUPPORTING` | `api/index.js` | 1,097 | `701edb35a86c0423002ca7177257b842b1f9d7b9037958d8c776dfe30fe7bdbb` |
| `SUPPORTING` | `scripts/build-api.mjs` | 592 | `bcf234b15e928b8a14a63b6ebbdbae40e33795d8db566c13888d255e32046e87` |

> **Note:** `SUPPORTING` files (`firestore.rules`, `DRAFT_firestore.rules`, `storage.rules`, `DRAFT_storage.rules`, `firebase-blueprint.json`, `eslint.config.mjs`, `api/index.js`, `scripts/build-api.mjs`) are unchanged in this pass and included for integrity verification. Only `NEW`, `UPDATED`, and `REBUILT` files modify your local working tree.

---

## 2. Step 1 — Set Paths & Verify ZIP Hash (No Changes Yet)

```powershell
# Adjust these two paths to match your Windows machine
$RepoPath   = 'C:\Projects\muncomputer786-1'
$ZipPath    = 'C:\Downloads\mun-computer-erp-devils-advocate-staging-v1.1.0-20261205.zip'
$Timestamp  = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupPath = "$RepoPath-backup-$Timestamp"
$StagePath  = "$env:TEMP\mun-erp-stage-$Timestamp"

# Verify the downloaded ZIP file exists and compute its SHA-256
if (-not (Test-Path -LiteralPath $ZipPath)) { throw "ZIP not found: $ZipPath" }
Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256 | Format-List Path, Hash
# Compare the printed Hash against the ZIP SHA-256 published in the Final Audit Report.
```

---

## 3. Step 2 — Check Git Working Tree & Create Full Local Backup

Do **NOT** run `git reset --hard`, `git clean -fd`, or force-push commands.

```powershell
Push-Location -LiteralPath $RepoPath
try {
    git status
    git branch --show-current
} finally {
    Pop-Location
}

# Create a full backup copy of the repository BEFORE replacing any file
# (Excludes node_modules and dist for speed; .env* and .backups are preserved untouched)
robocopy $RepoPath $BackupPath /E /XD node_modules dist .next /R:1 /W:1 /NFL /NDL | Out-Null
Write-Host "Backup created at: $BackupPath" -ForegroundColor Green
```

---

## 4. Step 3 — Extract to Temporary Staging Folder & Verify Every File SHA-256

```powershell
Expand-Archive -LiteralPath $ZipPath -DestinationPath $StagePath -Force

$ExpectedHashes = @{
    'server/securityStore.ts' = '2894d2dd1707a082b3e3ff40aa935f95bec32ac108b8fa903e6482407c8af972'
    'server/phase08/phase08Store.ts' = 'e21d1bbdadc5e9ea98d26c7d1f85d8d766a8b512eed5b8efa14124531e32558f'
    'server/phase08/phase08Routes.ts' = '320e7530418a3bc9428454d5a3fe94fb2e3b9f03bcf42fac07be25e28cc0971a'
    'server/phase09/qaStore.ts' = '3fe8fa9a6f47e674bd34931b98d3bc3433551b403646f1b98fca5585254a3b81'
    'server/app.ts' = '6d76d0e1116c80b9702f25483e16a0a781cd471e4c783fb59d8542517e619030'
    'server/firestoreRepo.ts' = 'c68f6ac0c3c5dd64ac8ac9bd2dbf8b5a6b250c5848198c200ee7ac4147eb0207'
    'server/authRoutes.ts' = 'd4fb1f0b1012f578f6a66014d61f0ee3a5987ba77a9bf84d1766c5dcb91600a0'
    'server/erpRoutes.ts' = '6e8cd69fee25850ebb777729e7a8865e2cf6113f985dc5b82d38328095181b16'
    'server/backup/backupRoutes.ts' = 'af5ba7e0fa2fba84a21b27c399cf863053c79a9d28418729d5c94ddce8658195'
    'server/captchaService.ts' = '0f7ac24e2d4ba53e4ddb0115537a8256bb4ebe7823e96a37f9af416c16195f36'
    'frontend/pages/reports/ReportPrintModal.tsx' = '2c3a0628d249d734967f19d188e79b9715a72e3adafdfc5de2631641101a73dc'
    '.env.example' = '8296bb06c645e315fa145640afeceeec4d4684d036d9e26c2f054827f5f3376d'
    'package.json' = '2aeb5d36da926ba91410f0f9a2f477f4d4d984d1be2ca6c080a683c0b6b77b16'
    'tests/devils_advocate_remediation.test.ts' = 'eb2bc6311d97ee6b8c1de995f08ed093f3bc4fd99026619f4420d0b61e1e1443'
    'api/_serverHandler.cjs' = '7182432525d586a38d37550cfa87648512729d47719be902bf4275b8f9270ac1'
    'firestore.rules' = 'c3f05f9ba195fab133f286d4c6726252d5228f7d414c676e28a18f16dcc625ad'
    'DRAFT_firestore.rules' = 'c3f05f9ba195fab133f286d4c6726252d5228f7d414c676e28a18f16dcc625ad'
    'storage.rules' = '815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087'
    'DRAFT_storage.rules' = '815f149110911dc7ac34eae70116a371f967d6e25bb1bdd860dbbfd74c958087'
    'firebase-blueprint.json' = '7a75e42b6ef3854152c427f3b2a4d1f889e3c8df08701f65e5076bd5592c3174'
    'eslint.config.mjs' = '4833652232b39a693e812c36c8873d1d4cf7d6a4630bfca796308d5eb4b4a659'
    'api/index.js' = '701edb35a86c0423002ca7177257b842b1f9d7b9037958d8c776dfe30fe7bdbb'
    'scripts/build-api.mjs' = 'bcf234b15e928b8a14a63b6ebbdbae40e33795d8db566c13888d255e32046e87'
}

$Mismatches = @()
foreach ($rel in $ExpectedHashes.Keys) {
    $winRel = $rel -replace '/', '\'
    $stagedFile = Join-Path $StagePath $winRel
    if (-not (Test-Path -LiteralPath $stagedFile)) {
        $Mismatches += "MISSING: $rel"
        continue
    }
    $actual = (Get-FileHash -LiteralPath $stagedFile -Algorithm SHA256).Hash.ToLowerInvariant()
    $expected = $ExpectedHashes[$rel].ToLowerInvariant()
    if ($actual -ne $expected) {
        $Mismatches += "MISMATCH: $rel (expected $expected, got $actual)"
    }
}

if ($Mismatches.Count -gt 0) {
    $Mismatches | ForEach-Object { Write-Error $_ }
    throw "Hash verification FAILED. Aborting sync; your local repository was NOT modified."
}
Write-Host "ALL $($ExpectedHashes.Count) staged files passed SHA-256 verification." -ForegroundColor Green
```

---

## 5. Step 4 — Safely Copy Only NEW, UPDATED, and REBUILT Files

This never touches `.env`, `.env.local`, `.env.production`, `.backups\`, `backend\`, or `database\`.

```powershell
$FilesToApply = @(
    'server/securityStore.ts'
    'server/phase08/phase08Store.ts'
    'server/phase08/phase08Routes.ts'
    'server/phase09/qaStore.ts'
    'server/app.ts'
    'server/firestoreRepo.ts'
    'server/authRoutes.ts'
    'server/erpRoutes.ts'
    'server/backup/backupRoutes.ts'
    'server/captchaService.ts'
    'frontend/pages/reports/ReportPrintModal.tsx'
    '.env.example'
    'package.json'
    'tests/devils_advocate_remediation.test.ts'
    'api/_serverHandler.cjs'
)

foreach ($rel in $FilesToApply) {
    $winRel = $rel -replace '/', '\'
    $src = Join-Path $StagePath $winRel
    $dst = Join-Path $RepoPath $winRel
    $dstDir = Split-Path -Path $dst -Parent
    if (-not (Test-Path -LiteralPath $dstDir)) {
        New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
    }
    Copy-Item -LiteralPath $src -Destination $dst -Force
}

# Re-verify SHA-256 hashes inside the destination repository
$PostErrors = @()
foreach ($rel in $FilesToApply) {
    $winRel = $rel -replace '/', '\'
    $dst = Join-Path $RepoPath $winRel
    $actual = (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash.ToLowerInvariant()
    $expected = $ExpectedHashes[$rel].ToLowerInvariant()
    if ($actual -ne $expected) {
        $PostErrors += "POST-COPY MISMATCH: $rel"
    }
}
if ($PostErrors.Count -gt 0) {
    $PostErrors | ForEach-Object { Write-Error $_ }
    throw "Post-copy hash verification failed! Restore from $BackupPath."
}
Write-Host "Applied and verified $($FilesToApply.Count) files successfully." -ForegroundColor Green
```

*(Optional check)* Confirm local rules match the archive's `SUPPORTING` copies:

```powershell
foreach ($rule in @('firestore.rules','DRAFT_firestore.rules','storage.rules','DRAFT_storage.rules')) {
    $localHash = (Get-FileHash -LiteralPath (Join-Path $RepoPath $rule) -Algorithm SHA256).Hash.ToLowerInvariant()
    $match = ($localHash -eq $ExpectedHashes[$rule].ToLowerInvariant())
    Write-Host "$rule matches archive: $match"
}
```

---

## 6. Step 5 — Local Verification (Before Any Staging Deployment)

```powershell
Push-Location -LiteralPath $RepoPath
try {
    git status
    git diff --stat

    npm run lint
    npx eslint firestore.rules DRAFT_firestore.rules
    npm test

    # Required before production (requires Java JDK 11+ & Firebase CLI):
    java -version
    firebase emulators:exec --only firestore "npx tsx --test tests/firestore.rules.test.ts tests/firestore.rules.emulator.test.ts"

    # Optional: rebuild production frontend + Vercel serverless bundle locally
    npm run build

    # Optional: generate/update package-lock.json and audit dependencies
    npm install --package-lock-only
    npm audit --audit-level=high
} finally {
    Pop-Location
}
```

---

## 7. Step 6 — Safe Rollback (If Needed)

If anything behaves unexpectedly, copy back from `$BackupPath` instead of running destructive Git resets:

```powershell
foreach ($rel in $FilesToApply) {
    $winRel = $rel -replace '/', '\'
    $bak = Join-Path $BackupPath $winRel
    $dst = Join-Path $RepoPath $winRel
    if (Test-Path -LiteralPath $bak) {
        Copy-Item -LiteralPath $bak -Destination $dst -Force
    }
}
Write-Host "Restored previous file versions from $BackupPath." -ForegroundColor Yellow
```

*(Clean up temporary staging folder when finished: `Remove-Item -LiteralPath $StagePath -Recurse -Force`)*
