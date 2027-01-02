---
name: sui-security-guard
description: Use when setting up security scanning, detecting leaked secrets/API keys, implementing pre-commit hooks, or auditing a Sui Move contract for security/architecture/quality issues. Triggers on "security scan", "detect secrets", "pre-commit hook", "security audit setup", "API key leaked", and on contract-level review requests like "audit this contract", "review access control", "is this Move safe", "check for vulnerabilities", "Move security review", "AdminCap leaked", "revoke a capability", "capability or allowlist" — these load the SEC/DES/PAT/TST/QA/CFG finding registry in references/move-security-findings.md. For offensive/adversarial testing (attack vector discovery, writing exploits/PoCs), use sui-red-team instead. For Move style/idiom quality (non-security), use move-code-quality.
---

# SUI Security Guard

**Secret detection and pre-commit hooks for SUI projects.**

## Secret Detection

Scan the project for leaked secrets using grep patterns:

```bash
# SUI private keys
grep -rn 'suiprivkey1[a-zA-Z0-9]\{44\}' --include='*.ts' --include='*.move' --include='*.json' .

# Mnemonics (12+ word phrases that look like BIP39)
grep -rn '\b\(abandon\|ability\|able\|about\|above\)' --include='*.ts' --include='*.env' .

# API keys
grep -rn 'sk-[a-zA-Z0-9]\{20,\}\|sk-ant-[a-zA-Z0-9-]\{20,\}' .

# AWS credentials
grep -rn 'AKIA[A-Z0-9]\{16\}' .

# .env files that shouldn't be committed
git ls-files '*.env' '.env*'
```

If any matches are found: **rotate the key immediately**, then use `git-filter-repo` or `BFG Repo-Cleaner` to purge from git history.

## Pre-commit Hook Setup

Create `.git/hooks/pre-commit` to block secrets before they enter git:

```bash
#!/bin/sh
# Scan staged files for secrets before committing

STAGED=$(git diff --cached --name-only --diff-filter=ACM)

# Check for SUI private keys
if echo "$STAGED" | xargs grep -l 'suiprivkey1' 2>/dev/null; then
  echo "❌ SUI private key detected in staged files. Commit blocked."
  exit 1
fi

# Check for .env files
if echo "$STAGED" | grep -q '\.env$\|\.env\.'; then
  echo "❌ .env file staged for commit. Add to .gitignore."
  exit 1
fi

# Check for common API key patterns
if echo "$STAGED" | xargs grep -l 'sk-[a-zA-Z0-9]\{20,\}' 2>/dev/null; then
  echo "❌ API key pattern detected. Commit blocked."
  exit 1
fi

echo "✅ Security scan passed."
```

```bash
# Install the hook
chmod +x .git/hooks/pre-commit
```

For team-wide enforcement, use a shared hooks directory:
```bash
git config core.hooksPath .githooks/
# Then commit .githooks/pre-commit to the repo
```

## .gitignore Essentials

Ensure these are in `.gitignore`:
```
.env
.env.*
!.env.example
*.pem
*.key
```

## Security Checklist

Before deployment, verify:
- [ ] No hardcoded private keys or mnemonics in source
- [ ] `.env` files in `.gitignore`
- [ ] No API keys in frontend code (browser-accessible)
- [ ] AdminCap / UpgradeCap properly guarded (not public transfer)
- [ ] Pre-commit hook installed and active
- [ ] If the package calls `seal::bf_hmac_encryption::decrypt` / `verify_derived_keys`: the key-server `PublicKey` values come from the **package's own** stored config or the on-chain key-server objects — **never** from a caller-supplied argument. Seal validates neither (`new_public_key` validates only the G2 encoding of the bytes, never their provenance; both functions document *"It is up to the caller to ensure that the given public keys are from the correct key servers"*), so an attacker who supplies both the public keys and the `EncryptedObject` gets back **a plaintext of their own choosing** that the package treats as key-server-authorized. This is a forgery break, not a confidentiality break — a genuine ciphertext still makes `decrypt` return `none()` (at the degree / randomness-scalar / `verify_nonce` gates, never reaching the MAC). See `sui-red-team` for the full vector.

## Move Contract Audit (deep review)

For a structured security/architecture review of Move source — beyond secret scanning —
use **[`references/move-security-findings.md`](references/move-security-findings.md)**: a 40-check
finding registry (SEC / DES / PAT / TST / QA / CFG) with S1–S4 severities and a 6-phase workflow,
distilled from MystenLabs' Move-code-review skill. Load it when the task is "audit this contract",
"review access control", "is this Move safe", or any contract-level security analysis. Supports
scoped reviews — report only the requested ID prefixes.

The registry checks that capabilities are used (`SEC-AC-3`, `PAT-CP-1`) but not how they are revoked, and it has nothing on randomness. Check both with their own pages:

- **Capabilities** (capability or address list, revocation, rotation, custody): [`references/capability-lifecycle.md`](references/capability-lifecycle.md). Report a privileged capability with no way to revoke it as a finding; it has to be designed before the first publish.
- **Randomness**: [`../sui-developer/references/randomness.md`](../sui-developer/references/randomness.md). A `public` function that takes `Random` or `RandomGenerator` compiles with only a lint warning, so a green build proves nothing here.

## Integration

- **Called by:** `sui-full-stack` (throughout development)
- For deep Move-contract auditing, use `references/move-security-findings.md` (above)
- For offensive/adversarial testing (attack vectors, exploits), use `sui-red-team`
- For code quality / Move style best practices, use `move-code-quality`
